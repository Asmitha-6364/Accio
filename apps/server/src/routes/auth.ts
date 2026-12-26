import {
  createApiToken,
  CreateApiTokenInputSchema,
  getProfile,
  listApiTokens,
  login,
  LoginInputSchema,
  revokeToken,
  signup,
  SignupInputSchema,
  updateProfile,
  UpdateProfileInputSchema,
  type DbClient,
} from "@twiggy/core";
import { Router, type CookieOptions, type NextFunction, type Response } from "express";
import {
  createRequireAuth,
  getAuth,
  SESSION_COOKIE_NAME,
  type AuthenticatedRequest,
} from "../middleware/auth.js";

export interface AuthRouterOptions {
  readonly db: DbClient;
  readonly isProduction: boolean;
  readonly sessionTtlHours: number;
  readonly now?: () => Date;
}

function cookieOptions(expiresAtIso: string, isProduction: boolean): CookieOptions {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax",
    expires: new Date(expiresAtIso),
    path: "/",
  };
}

export function createAuthRouter(options: AuthRouterOptions): Router {
  const router = Router();
  const now = options.now ?? (() => new Date());
  const requireAuth = createRequireAuth(options.db, now);

  router.post("/auth/signup", async (req, res: Response, next: NextFunction) => {
    try {
      const input = SignupInputSchema.parse(req.body);
      const result = await signup(options.db, input, {
        sessionTtlHours: options.sessionTtlHours,
        now,
      });
      res.cookie(
        SESSION_COOKIE_NAME,
        result.token,
        cookieOptions(result.expires_at, options.isProduction),
      );
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/auth/login", async (req, res: Response, next: NextFunction) => {
    try {
      const input = LoginInputSchema.parse(req.body);
      const result = await login(options.db, input, {
        sessionTtlHours: options.sessionTtlHours,
        now,
      });
      res.cookie(
        SESSION_COOKIE_NAME,
        result.token,
        cookieOptions(result.expires_at, options.isProduction),
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/auth/logout",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = getAuth(req);
        await revokeToken(options.db, auth.user.id, auth.tokenId, now());
        res.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
        res.status(200).json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/auth/me",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = getAuth(req);
        const user = await getProfile(options.db, auth.user.id);
        res.status(200).json({ user });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/auth/tokens",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = getAuth(req);
        const tokens = await listApiTokens(options.db, auth.user.id);
        res.status(200).json({ tokens });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/auth/tokens",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = getAuth(req);
        const input = CreateApiTokenInputSchema.parse(req.body ?? {});
        const created = await createApiToken(options.db, auth.user.id, input, { now });
        res.status(201).json(created);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/auth/tokens/:id",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = getAuth(req);
        const tokenId = req.params.id;
        if (!tokenId) {
          res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Missing token id" } });
          return;
        }
        const revoked = await revokeToken(options.db, auth.user.id, tokenId, now());
        res.status(200).json({ token: revoked });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/profile",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = getAuth(req);
        const user = await getProfile(options.db, auth.user.id);
        res.status(200).json({ user });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/profile",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = getAuth(req);
        const input = UpdateProfileInputSchema.parse(req.body);
        const user = await updateProfile(options.db, auth.user.id, input, now());
        res.status(200).json({ user });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
