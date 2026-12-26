import { createPostgresDb } from "@twiggy/core";
import { createApp } from "../src/app.js";
import { parseServerEnv } from "../src/env.js";

const env = parseServerEnv();
const conn = createPostgresDb(env.DATABASE_URL, 3);
const corsOrigins = env.CORS_ORIGINS.split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const app = createApp({
  db: conn.db,
  corsOrigins,
  isProduction: env.NODE_ENV === "production",
  sessionTtlHours: env.SESSION_TTL_HOURS,
  evalTokenTtlHours: env.EVAL_TOKEN_TTL_HOURS,
  evalTokenEnabled: env.EVAL_TOKEN_ENABLED,
  evalTokenRateLimitMax: env.EVAL_TOKEN_RATE_LIMIT_MAX,
  evalTokenRateLimitWindowMs: env.EVAL_TOKEN_RATE_LIMIT_WINDOW_MS,
});

export default app;
