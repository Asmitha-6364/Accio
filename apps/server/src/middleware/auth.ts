import {
  authenticateToken,
  DomainError,
  type AuthenticatedContext,
  type DbClient,
} from "@twiggy/core";
import type { NextFunction, Request, Response } from "express";

export const SESSION_COOKIE_NAME = "twiggy_session";

export interface AuthenticatedRequest extends Request {
  auth?: AuthenticatedContext;
}

export function extractBearerOrCookieToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header === "string") {
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
    if (match?.[1]) {
      return match[1];
    }
  }
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const cookieToken = cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken.trim().length > 0) {
    return cookieToken.trim();
  }
  return null;
}

export function createRequireAuth(db: DbClient, now: () => Date = () => new Date()) {
  return async (req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = extractBearerOrCookieToken(req);
      if (!token) {
        throw new DomainError("UNAUTHORIZED", "Authentication required", 401);
      }
      req.auth = await authenticateToken(db, token, { now });
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function getAuth(req: AuthenticatedRequest): AuthenticatedContext {
  if (!req.auth) {
    throw new DomainError("UNAUTHORIZED", "Authentication required", 401);
  }
  return req.auth;
}
