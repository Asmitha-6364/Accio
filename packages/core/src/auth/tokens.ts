import { createHash, randomBytes } from "node:crypto";
import type { TokenKind } from "../schemas/common.js";

const TOKEN_PREFIX: Record<TokenKind, string> = {
  user: "twg_usr_",
  eval: "twg_evl_",
  api: "twg_api_",
};

export function generateOpaqueToken(kind: TokenKind): string {
  const secret = randomBytes(32).toString("base64url");
  return `${TOKEN_PREFIX[kind]}${secret}`;
}

export function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function addHours(base: Date, hours: number): Date {
  return new Date(base.getTime() + hours * 60 * 60 * 1000);
}
