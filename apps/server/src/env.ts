import { z } from "zod";

const BooleanEnvSchema = z
  .enum(["true", "false"])
  .default("true")
  .transform((v) => v === "true");

export const ServerEnvSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  CORS_ORIGINS: z.string().default("http://localhost:3000"),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 90).default(168),
  EVAL_TOKEN_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 7).default(24),
  EVAL_TOKEN_ENABLED: BooleanEnvSchema,
  EVAL_TOKEN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(30),
  EVAL_TOKEN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
});

export type ServerEnv = z.infer<typeof ServerEnvSchema>;

export function parseServerEnv(raw: NodeJS.ProcessEnv = process.env): ServerEnv {
  return ServerEnvSchema.parse(raw);
}
