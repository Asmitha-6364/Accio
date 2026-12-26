import { eq, sql } from "drizzle-orm";
import type { DbClient } from "../db/client.js";
import { rateLimitBuckets } from "../db/schema.js";

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly count: number;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

export async function checkRateLimit(
  db: DbClient,
  bucketKey: string,
  maxRequests: number,
  windowMs: number,
  now: Date = new Date(),
): Promise<RateLimitResult> {
  const nextWindowEnd = new Date(now.getTime() + windowMs);

  const result = await db
    .insert(rateLimitBuckets)
    .values({
      bucketKey,
      count: 1,
      windowEndsAt: nextWindowEnd,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: rateLimitBuckets.bucketKey,
      set: {
        count: sql`CASE WHEN ${rateLimitBuckets.windowEndsAt} <= ${now.toISOString()}::timestamptz THEN 1 ELSE ${rateLimitBuckets.count} + 1 END`,
        windowEndsAt: sql`CASE WHEN ${rateLimitBuckets.windowEndsAt} <= ${now.toISOString()}::timestamptz THEN ${nextWindowEnd.toISOString()}::timestamptz ELSE ${rateLimitBuckets.windowEndsAt} END`,
        updatedAt: now,
      },
    })
    .returning();

  const row = result[0];
  if (!row) {
    // Defensive fallback: query current row
    const current = await db
      .select()
      .from(rateLimitBuckets)
      .where(eq(rateLimitBuckets.bucketKey, bucketKey))
      .limit(1);
    const c = current[0]?.count ?? 1;
    return {
      allowed: c <= maxRequests,
      count: c,
      remaining: Math.max(0, maxRequests - c),
      retryAfterSeconds: Math.max(1, Math.ceil(windowMs / 1000)),
    };
  }

  const remainingMs = Math.max(0, row.windowEndsAt.getTime() - now.getTime());
  return {
    allowed: row.count <= maxRequests,
    count: row.count,
    remaining: Math.max(0, maxRequests - row.count),
    retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
  };
}
