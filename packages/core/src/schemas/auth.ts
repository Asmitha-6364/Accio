import { z } from "zod";
import { DietSchema, TokenKindSchema } from "./common.js";

export const AllergenListInputSchema = z
  .array(z.string().trim().min(1).max(64))
  .max(20)
  .default([]);

export const BudgetInputSchema = z.number().int().positive().max(100_000);

export const SignupInputSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(255),
    password: z.string().min(8).max(128),
    name: z.string().trim().min(1).max(120),
    address: z.string().trim().min(3).max(300),
    city: z.string().trim().min(2).max(80),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    diet: DietSchema.default("veg"),
    allergens: AllergenListInputSchema,
    default_budget: BudgetInputSchema.nullable().optional(),
  })
  .strict();
export type SignupInput = z.infer<typeof SignupInputSchema>;

export const LoginInputSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(255),
    password: z.string().min(1).max(128),
  })
  .strict();
export type LoginInput = z.infer<typeof LoginInputSchema>;

export const UpdateProfileInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    address: z.string().trim().min(3).max(300).optional(),
    city: z.string().trim().min(2).max(80).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    diet: DietSchema.optional(),
    allergens: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
    default_budget: BudgetInputSchema.nullable().optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((v) => v !== undefined), {
    message: "At least one profile field must be provided",
  });
export type UpdateProfileInput = z.infer<typeof UpdateProfileInputSchema>;

export const EvalTokenInputSchema = z
  .object({
    diet: DietSchema,
    allergens: AllergenListInputSchema,
    city: z.string().trim().min(2).max(80),
    budget: BudgetInputSchema.nullable().optional(),
  })
  .strict();
export type EvalTokenInput = z.infer<typeof EvalTokenInputSchema>;

export const CreateApiTokenInputSchema = z
  .object({
    label: z.string().trim().min(1).max(80).optional(),
    ttl_hours: z.number().int().min(1).max(24 * 90).optional(),
  })
  .strict();
export type CreateApiTokenInput = z.infer<typeof CreateApiTokenInputSchema>;

export const UserProfileSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  name: z.string(),
  address: z.string(),
  city: z.string(),
  lat: z.number(),
  lng: z.number(),
  diet: DietSchema,
  allergens: z.array(z.string()),
  default_budget: z.number().int().nullable(),
  is_eval: z.boolean(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type UserProfile = z.infer<typeof UserProfileSchema>;

export const AuthResponseSchema = z.object({
  user: UserProfileSchema,
  token: z.string().min(1),
  expires_at: z.string().datetime(),
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

export const EvalTokenResponseSchema = z.object({
  token: z.string().min(1),
});
export type EvalTokenResponse = z.infer<typeof EvalTokenResponseSchema>;

export const ApiTokenMetadataSchema = z.object({
  id: z.string().uuid(),
  kind: TokenKindSchema,
  label: z.string().nullable(),
  expires_at: z.string().datetime(),
  revoked_at: z.string().datetime().nullable(),
  created_at: z.string().datetime(),
});
export type ApiTokenMetadata = z.infer<typeof ApiTokenMetadataSchema>;

export const ApiTokenCreatedSchema = ApiTokenMetadataSchema.extend({
  token: z.string().min(1),
});
export type ApiTokenCreated = z.infer<typeof ApiTokenCreatedSchema>;
