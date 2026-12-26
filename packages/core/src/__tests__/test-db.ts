import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { DbClient } from "../db/client.js";
import { schema } from "../db/schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_FOLDER = path.resolve(__dirname, "../../drizzle");
export const DATASET_DIR = path.resolve(
  __dirname,
  "../../../../data/1797832421911-twiggy_genie_v1/twiggy_genie_v1",
);

export interface TestDb {
  readonly pglite: PGlite;
  readonly db: DbClient;
  close(): Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const pglite = new PGlite();
  const db = drizzle(pglite, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return {
    pglite,
    db: db as unknown as DbClient,
    async close() {
      await pglite.close();
    },
  };
}
