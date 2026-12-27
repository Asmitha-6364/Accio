import type { DbClient } from "@twiggy/core";
import type { LanguageModel } from "ai";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express, type Request } from "express";
import {
  handleStatelessMcpMethodNotAllowed,
  handleStatelessMcpPost,
} from "./mcp/server.js";
import { createRequireAuth, getAuth, type AuthenticatedRequest } from "./middleware/auth.js";
import { errorHandler } from "./middleware/error.js";
import { createAuthRouter } from "./routes/auth.js";
import { createCartOrdersRouter } from "./routes/cart-orders.js";
import { createChatRouter } from "./routes/chat.js";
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
  readonly ssePollMs?: number | undefined;
  readonly sseMaxDurationMs?: number | undefined;
  readonly resolveModel?: () => {
    readonly model: LanguageModel;
    readonly provider: string;
    readonly modelId: string;
  };
  readonly resolveMcpUrl?: (req: Request) => string;
  readonly now?: () => Date;
}

function defaultResolveMcpUrl(req: Request): string {
  const proto = req.headers["x-forwarded-proto"] ?? req.protocol ?? "http";
  const host = req.headers["x-forwarded-host"] ?? req.get("host") ?? "127.0.0.1:4000";
  return `${String(proto).split(",")[0]?.trim()}://${String(host).split(",")[0]?.trim()}/mcp`;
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

  app.get("/", (_req, res) => {
    res.status(200).json({
      service: "twiggy-genie-server",
      status: "ok",
      health: "/api/health",
      mcp: "/mcp",
    });
  });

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

  app.use(
    "/api",
    createCartOrdersRouter({
      db: config.db,
      confirmationTtlSeconds: config.confirmationTtlSeconds,
      simStepSeconds: config.simStepSeconds,
      ssePollMs: config.ssePollMs,
      sseMaxDurationMs: config.sseMaxDurationMs,
      now,
    }),
  );

  if (config.resolveModel) {
    app.use(
      "/api",
      createChatRouter({
        db: config.db,
        resolveModel: config.resolveModel,
        resolveMcpUrl: config.resolveMcpUrl ?? defaultResolveMcpUrl,
        now,
      }),
    );
  }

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
