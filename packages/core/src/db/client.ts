import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { schema } from "./schema.js";

export type DbClient = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface PostgresConnection {
  readonly db: DbClient;
  close(): Promise<void>;
}

export function createPostgresDb(databaseUrl: string, maxConnections = 5): PostgresConnection {
  const client = postgres(databaseUrl, {
    max: maxConnections,
    prepare: false,
  });
  const db = drizzle(client, { schema }) as unknown as DbClient;
  return {
    db,
    async close() {
      await client.end({ timeout: 5 });
    },
  };
}
