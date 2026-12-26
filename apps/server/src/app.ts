import type { DbClient } from "@twiggy/core";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express } from "express";
import {
  handleStatelessMcpMethodNotAllowed,
  handleStatelessMcpPost,
} from "./mcp/server.js";
import { createRequireAuth, getAuth, type AuthenticatedRequest } from "./middleware/auth.js";
import { errorHandler } from "./middleware/error.js";
import { createAuthRouter } from "./routes/auth.js";
import { createCartOrdersRouter } from "./routes/cart-orders.js";
import { createEvalRouter } from "./routes/eval.js";

export interface AppConfig {
  readonly db: DbClient;
  readonly corsOrigins: readonly string[];
  readonly isProduction: boolean;
  readonly sessionTtlHours: number;
  readonly evalTokenTtlHours: number;
  readonly evalTokenEnabled: boolean;
  readonly evalTokenRateLimitMax: number;
  readonly evalTokenRateLimitWindowMs: number;
  readonly confirmationTtlSeconds?: number | undefined;
  readonly simStepSeconds?: number | undefined;
  readonly now?: () => Date;
}

export function createApp(config: AppConfig): Express {
  const app = express();
  const now = config.now ?? (() => new Date());

  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || config.corsOrigins.includes(origin) || config.corsOrigins.includes("*")) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: "256kb" }));
  app.use(cookieParser());

  app.get("/api/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.use(
    "/api",
    createAuthRouter({
      db: config.db,
      isProduction: config.isProduction,
      sessionTtlHours: config.sessionTtlHours,
      now,
    }),
  );

  app.use(
    "/api",
    createEvalRouter({
      db: config.db,
      enabled: config.evalTokenEnabled,
      evalTokenTtlHours: config.evalTokenTtlHours,
      rateLimitMax: config.evalTokenRateLimitMax,
      rateLimitWindowMs: config.evalTokenRateLimitWindowMs,
      now,
    }),
  );

  app.use("/api", createCartOrdersRouter(config.db, now));

  // Remote MCP server over stateless Streamable HTTP (Vercel-compatible).
  const requireMcpAuth = createRequireAuth(config.db, now);
  app.post("/mcp", requireMcpAuth, async (req: AuthenticatedRequest, res) => {
    await handleStatelessMcpPost(req, res, {
      db: config.db,
      auth: getAuth(req),
      confirmationTtlSeconds: config.confirmationTtlSeconds,
      simStepSeconds: config.simStepSeconds,
      now,
    });
  });
  app.get("/mcp", requireMcpAuth, handleStatelessMcpMethodNotAllowed);
  app.delete("/mcp", requireMcpAuth, handleStatelessMcpMethodNotAllowed);

  app.use((_req, res) => {
    res.status(404).json({
      error: {
        code: "NOT_FOUND",
        message: "Route not found",
      },
    });
  });

  app.use(errorHandler);

  return app;
}
