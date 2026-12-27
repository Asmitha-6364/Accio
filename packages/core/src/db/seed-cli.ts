import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPostgresDb } from "./client.js";
import { loadRootEnv } from "./load-env.js";
import { seedCatalog } from "./seed.js";

loadRootEnv();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const databaseUrl = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

if (!databaseUrl) {
  console.error("Missing DATABASE_URL_UNPOOLED or DATABASE_URL");
  process.exit(1);
}

function resolveDataDir(): string {
  const configured = process.env.SEED_DATA_DIR?.trim();
  if (!configured) {
    return path.resolve(
      repoRoot,
      "data/1797832421911-twiggy_genie_v1/twiggy_genie_v1",
    );
  }
  if (path.isAbsolute(configured)) {
    return configured;
  }
  const fromCwd = path.resolve(process.cwd(), configured);
  if (existsSync(fromCwd)) {
    return fromCwd;
  }
  return path.resolve(repoRoot, configured);
}

const dataDir = resolveDataDir();

const conn = createPostgresDb(databaseUrl, 1);

try {
  const summary = await seedCatalog(conn.db, dataDir);
  console.log("Seed complete:", JSON.stringify(summary, null, 2));
} finally {
  await conn.close();
}
