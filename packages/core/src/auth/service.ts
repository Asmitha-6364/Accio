import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { DbClient } from "../db/client.js";
import { apiTokens, carts, users, type ApiTokenRow, type UserRow } from "../db/schema.js";
import { DomainError } from "../errors.js";
import {
  type ApiTokenCreated,
  type ApiTokenMetadata,
  type AuthResponse,
  type CreateApiTokenInput,
  CreateApiTokenInputSchema,
  type EvalTokenInput,
  EvalTokenInputSchema,
  type EvalTokenResponse,
  type LoginInput,
  LoginInputSchema,
  type SignupInput,
  SignupInputSchema,
  type UpdateProfileInput,
  UpdateProfileInputSchema,
  type UserProfile,
} from "../schemas/auth.js";
import { getCityCenter, normalizeAllergens, normalizeCityName, type TokenKind } from "../schemas/common.js";
import { hashPassword, verifyPassword } from "./password.js";
import { addHours, generateOpaqueToken, hashToken } from "./tokens.js";

export interface AuthenticatedContext {
  readonly user: UserProfile;
  readonly tokenId: string;
  readonly tokenKind: TokenKind;
  readonly tokenExpiresAt: Date;
}

export interface AuthServiceOptions {
  readonly sessionTtlHours?: number;
  readonly evalTokenTtlHours?: number;
  readonly apiTokenTtlHours?: number;
  readonly now?: () => Date;
}

const DEFAULT_SESSION_TTL_HOURS = 168;
const DEFAULT_EVAL_TTL_HOURS = 24;
const DEFAULT_API_TOKEN_TTL_HOURS = 24 * 30;

export function toUserProfile(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    address: row.address,
    city: row.city,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet,
    allergens: [...row.allergens],
    default_budget: row.defaultBudget,
    is_eval: row.isEval,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

function toTokenMetadata(row: ApiTokenRow): ApiTokenMetadata {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    expires_at: row.expiresAt.toISOString(),
    revoked_at: row.revokedAt ? row.revokedAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
  };
}

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const candidate = err as { code?: unknown; cause?: { code?: unknown } };
  return candidate.code === "23505" || candidate.cause?.code === "23505";
}

export async function issueToken(
  db: DbClient,
  userId: string,
  kind: TokenKind,
  ttlHours: number,
  label: string | null = null,
  now: Date = new Date(),
): Promise<{ readonly rawToken: string; readonly row: ApiTokenRow }> {
  const rawToken = generateOpaqueToken(kind);
  const tokenHash = hashToken(rawToken);
  const expiresAt = addHours(now, ttlHours);

  const inserted = await db
    .insert(apiTokens)
    .values({
      userId,
      tokenHash,
      kind,
      label,
      expiresAt,
    })
    .returning();

  const row = inserted[0];
  if (!row) {
    throw new Error("Failed to persist API token");
  }
  return { rawToken, row };
}

export async function signup(
  db: DbClient,
  rawInput: SignupInput,
  options: AuthServiceOptions = {},
): Promise<AuthResponse> {
  const input = SignupInputSchema.parse(rawInput);
  const now = (options.now ?? (() => new Date()))();
  const ttlHours = options.sessionTtlHours ?? DEFAULT_SESSION_TTL_HOURS;

  const city = normalizeCityName(input.city);
  const fallback = getCityCenter(city);
  const lat = input.lat ?? fallback.lat;
  const lng = input.lng ?? fallback.lng;
  const allergens = normalizeAllergens(input.allergens);
  const passwordHash = await hashPassword(input.password);

  let createdUser: UserRow;
  try {
    createdUser = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(users)
        .values({
          email: input.email,
          passwordHash,
          name: input.name,
          address: input.address,
          city,
          lat,
          lng,
          diet: input.diet,
          allergens,
          defaultBudget: input.default_budget ?? null,
          isEval: false,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      const userRow = inserted[0];
      if (!userRow) {
        throw new Error("Failed to insert user");
      }

      await tx.insert(carts).values({
        userId: userRow.id,
        restaurantId: null,
        updatedAt: now,
      });

      return userRow;
    });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      throw new DomainError(
        "EMAIL_ALREADY_EXISTS",
        "An account with this email already exists",
        409,
      );
    }
    throw err;
  }

  const { rawToken, row: tokenRow } = await issueToken(
    db,
    createdUser.id,
    "user",
    ttlHours,
    "Web session",
    now,
  );

  return {
    user: toUserProfile(createdUser),
    token: rawToken,
    expires_at: tokenRow.expiresAt.toISOString(),
  };
}

export async function login(
  db: DbClient,
  rawInput: LoginInput,
  options: AuthServiceOptions = {},
): Promise<AuthResponse> {
  const input = LoginInputSchema.parse(rawInput);
  const now = (options.now ?? (() => new Date()))();
  const ttlHours = options.sessionTtlHours ?? DEFAULT_SESSION_TTL_HOURS;

  const found = await db
    .select()
    .from(users)
    .where(eq(users.email, input.email))
    .limit(1);

  const userRow = found[0];
  if (!userRow || !userRow.passwordHash) {
    throw new DomainError("INVALID_CREDENTIALS", "Invalid email or password", 401);
  }

  const valid = await verifyPassword(input.password, userRow.passwordHash);
  if (!valid) {
    throw new DomainError("INVALID_CREDENTIALS", "Invalid email or password", 401);
  }

  const { rawToken, row: tokenRow } = await issueToken(
    db,
    userRow.id,
    "user",
    ttlHours,
    "Web session",
    now,
  );

  return {
    user: toUserProfile(userRow),
    token: rawToken,
    expires_at: tokenRow.expiresAt.toISOString(),
  };
}

export async function authenticateToken(
  db: DbClient,
  rawToken: string,
  options: Pick<AuthServiceOptions, "now"> = {},
): Promise<AuthenticatedContext> {
  const trimmed = rawToken.trim();
  if (trimmed.length === 0) {
    throw new DomainError("UNAUTHORIZED", "Bearer token is required", 401);
  }

  const now = (options.now ?? (() => new Date()))();
  const tokenHash = hashToken(trimmed);

  const rows = await db
    .select({
      token: apiTokens,
      user: users,
    })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(eq(apiTokens.tokenHash, tokenHash))
    .limit(1);

  const match = rows[0];
  if (!match) {
    throw new DomainError("UNAUTHORIZED", "Invalid bearer token", 401);
  }

  if (match.token.revokedAt !== null) {
    throw new DomainError("TOKEN_REVOKED", "Token has been revoked", 401);
  }

  if (match.token.expiresAt.getTime() <= now.getTime()) {
    throw new DomainError("TOKEN_EXPIRED", "Token has expired", 401);
  }

  return {
    user: toUserProfile(match.user),
    tokenId: match.token.id,
    tokenKind: match.token.kind,
    tokenExpiresAt: match.token.expiresAt,
  };
}

export async function revokeToken(
  db: DbClient,
  userId: string,
  tokenId: string,
  now: Date = new Date(),
): Promise<ApiTokenMetadata> {
  const updated = await db
    .update(apiTokens)
    .set({ revokedAt: now })
    .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId)))
    .returning();

  const row = updated[0];
  if (!row) {
    throw new DomainError("NOT_FOUND", "Token not found", 404);
  }
  return toTokenMetadata(row);
}

export async function createApiToken(
  db: DbClient,
  userId: string,
  rawInput: CreateApiTokenInput = {},
  options: AuthServiceOptions = {},
): Promise<ApiTokenCreated> {
  const input = CreateApiTokenInputSchema.parse(rawInput);
  const now = (options.now ?? (() => new Date()))();
  const ttlHours = input.ttl_hours ?? options.apiTokenTtlHours ?? DEFAULT_API_TOKEN_TTL_HOURS;

  const { rawToken, row } = await issueToken(
    db,
    userId,
    "api",
    ttlHours,
    input.label ?? "API token",
    now,
  );

  return {
    ...toTokenMetadata(row),
    token: rawToken,
  };
}

export async function listApiTokens(
  db: DbClient,
  userId: string,
): Promise<ApiTokenMetadata[]> {
  const rows = await db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.createdAt));

  return rows.map(toTokenMetadata);
}

export async function getProfile(db: DbClient, userId: string): Promise<UserProfile> {
  const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const row = rows[0];
  if (!row) {
    throw new DomainError("NOT_FOUND", "User not found", 404);
  }
  return toUserProfile(row);
}

export async function updateProfile(
  db: DbClient,
  userId: string,
  rawInput: UpdateProfileInput,
  now: Date = new Date(),
): Promise<UserProfile> {
  const input = UpdateProfileInputSchema.parse(rawInput);

  const patch: Partial<typeof users.$inferInsert> = {
    updatedAt: now,
  };

  if (input.name !== undefined) patch.name = input.name;
  if (input.address !== undefined) patch.address = input.address;
  if (input.city !== undefined) {
    const city = normalizeCityName(input.city);
    patch.city = city;
    if (input.lat === undefined && input.lng === undefined) {
      const coords = getCityCenter(city);
      patch.lat = coords.lat;
      patch.lng = coords.lng;
    }
  }
  if (input.lat !== undefined) patch.lat = input.lat;
  if (input.lng !== undefined) patch.lng = input.lng;
  if (input.diet !== undefined) patch.diet = input.diet;
  if (input.allergens !== undefined) patch.allergens = normalizeAllergens(input.allergens);
  if (input.default_budget !== undefined) patch.defaultBudget = input.default_budget;

  const updated = await db
    .update(users)
    .set(patch)
    .where(eq(users.id, userId))
    .returning();

  const row = updated[0];
  if (!row) {
    throw new DomainError("NOT_FOUND", "User not found", 404);
  }
  return toUserProfile(row);
}

export async function createEvalUserAndToken(
  db: DbClient,
  rawInput: EvalTokenInput,
  options: AuthServiceOptions = {},
): Promise<EvalTokenResponse & { readonly user: UserProfile; readonly expires_at: string }> {
  const input = EvalTokenInputSchema.parse(rawInput);
  const now = (options.now ?? (() => new Date()))();
  const ttlHours = options.evalTokenTtlHours ?? DEFAULT_EVAL_TTL_HOURS;

  const city = normalizeCityName(input.city);
  const coords = getCityCenter(city);
  const allergens = normalizeAllergens(input.allergens);
  const evalEmail = `eval-${randomUUID()}@twiggy.local`;

  const createdUser = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(users)
      .values({
        email: evalEmail,
        passwordHash: null,
        name: "Eval User",
        address: `Default address, ${city}`,
        city,
        lat: coords.lat,
        lng: coords.lng,
        diet: input.diet,
        allergens,
        defaultBudget: input.budget ?? null,
        isEval: true,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const userRow = inserted[0];
    if (!userRow) {
      throw new Error("Failed to insert eval user");
    }

    await tx.insert(carts).values({
      userId: userRow.id,
      restaurantId: null,
      updatedAt: now,
    });

    return userRow;
  });

  const { rawToken, row: tokenRow } = await issueToken(
    db,
    createdUser.id,
    "eval",
    ttlHours,
    "Eval bearer token",
    now,
  );

  return {
    token: rawToken,
    user: toUserProfile(createdUser),
    expires_at: tokenRow.expiresAt.toISOString(),
  };
}
