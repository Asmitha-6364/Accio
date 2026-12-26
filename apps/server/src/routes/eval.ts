import {
  checkRateLimit,
  createEvalUserAndToken,
  DomainError,
  EvalTokenInputSchema,
  EvalTokenResponseSchema,
  hashToken,
  type DbClient,
} from "@twiggy/core";
import { Router, type NextFunction, type Request, type Response } from "express";

export interface EvalRouterOptions {
  readonly db: DbClient;
  readonly enabled: boolean;
  readonly evalTokenTtlHours: number;
  readonly rateLimitMax: number;
  readonly rateLimitWindowMs: number;
  readonly now?: () => Date;
}

function getClientKey(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  const rawIp =
    typeof forwarded === "string"
      ? (forwarded.split(",")[0]?.trim() ?? req.ip ?? "unknown")
      : (req.ip ?? req.socket.remoteAddress ?? "unknown");
  return `eval_token:${hashToken(rawIp)}`;
}

export function createEvalRouter(options: EvalRouterOptions): Router {
  const router = Router();
  const now = options.now ?? (() => new Date());

  router.post("/eval/token", async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!options.enabled) {
        throw new DomainError(
          "EVAL_TOKEN_DISABLED",
          "Eval token endpoint is disabled",
          403,
        );
      }

      const rate = await checkRateLimit(
        options.db,
        getClientKey(req),
        options.rateLimitMax,
        options.rateLimitWindowMs,
        now(),
      );

      res.setHeader("X-RateLimit-Limit", String(options.rateLimitMax));
      res.setHeader("X-RateLimit-Remaining", String(rate.remaining));

      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        throw new DomainError(
          "RATE_LIMIT_EXCEEDED",
          "Too many eval token requests; please retry later",
          429,
          { retry_after_seconds: rate.retryAfterSeconds },
        );
      }

      const input = EvalTokenInputSchema.parse(req.body);
      const created = await createEvalUserAndToken(options.db, input, {
        evalTokenTtlHours: options.evalTokenTtlHours,
        now,
      });

      const payload = EvalTokenResponseSchema.parse({ token: created.token });
      res.status(201).json(payload);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
