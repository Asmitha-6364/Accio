import { createPostgresDb } from "@twiggy/core";
import { createLanguageModel } from "../src/agent/provider.js";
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
  resolveModel: () =>
    createLanguageModel({
      provider: env.LLM_PROVIDER,
      model: env.LLM_MODEL ?? (env.LLM_PROVIDER === "google" ? env.GEMINI_MODEL : undefined),
      googleApiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
      openaiApiKey: env.OPENAI_API_KEY,
      groqApiKey: env.GROQ_API_KEY,
      openrouterApiKey: env.OPENROUTER_API_KEY,
    }),
  ...(env.MCP_SERVER_URL ? { resolveMcpUrl: () => env.MCP_SERVER_URL as string } : {}),
});

export default app;
