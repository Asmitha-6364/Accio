import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/**
 * End-to-end smoke test:
 *   health -> POST /api/eval/token -> MCP search_restaurants -> add_to_cart
 *          -> preview_order -> place_order -> track_order -> cancel_order
 *
 * Usage against a deployed server:
 *   SMOKE_BASE_URL=https://your-server.onrender.com pnpm --filter @twiggy/server smoke
 *
 * Usage locally (in-process Express + seeded PGlite Postgres):
 *   pnpm --filter @twiggy/server smoke
 */

interface ToolResponse {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string }>;
}

function assertOk(step: string, res: ToolResponse): Record<string, unknown> {
  if (res.isError) {
    throw new Error(`${step} failed: ${res.content?.[0]?.text ?? "unknown error"}`);
  }
  return res.structuredContent ?? {};
}

async function runAgainst(baseUrl: string, advanceClock?: (ms: number) => void): Promise<void> {
  console.log(`Target: ${baseUrl}`);

  // 1. Health
  const healthRes = await fetch(`${baseUrl}/api/health`);
  const health = await healthRes.json();
  console.log(`1. GET /api/health (${healthRes.status}) -> ${JSON.stringify(health)}`);
  if (!healthRes.ok) throw new Error("Health check failed");

  // 2. Eval token
  const tokRes = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    }),
  });
  const tokJson = (await tokRes.json()) as { token?: string };
  if (!tokRes.ok || !tokJson.token) {
    throw new Error(`POST /api/eval/token failed (${tokRes.status}): ${JSON.stringify(tokJson)}`);
  }
  console.log(
    `2. POST /api/eval/token (${tokRes.status}) -> token=${tokJson.token.slice(0, 14)}...`,
  );

  // Connect official MCP SDK client over Streamable HTTP
  const client = new Client({ name: "twiggy-smoke-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: { Authorization: `Bearer ${tokJson.token}` },
    },
  });
  await client.connect(transport);

  try {
    // 3. Search restaurants
    const searchData = assertOk(
      "search_restaurants",
      (await client.callTool({
        name: "search_restaurants",
        arguments: { cuisine: "South Indian", max_price: 350, limit: 2 },
      })) as ToolResponse,
    );
    const restaurants = (searchData.restaurants as Array<Record<string, unknown>>) ?? [];
    const first = restaurants[0];
    console.log(
      `3. MCP search_restaurants -> ${JSON.stringify({
        count: restaurants.length,
        first: first
          ? {
              id: first.id,
              name: first.name,
              eta_minutes: first.eta_minutes,
              is_open: first.is_open,
              text_sanitized: first.text_sanitized,
            }
          : null,
      })}`,
    );

    // 4. Add to cart (D0001)
    const cartData = assertOk(
      "add_to_cart",
      (await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 1 },
      })) as ToolResponse,
    );
    console.log(`4. MCP add_to_cart -> ${JSON.stringify(cartData)}`);

    // 5. Preview order
    const preview = assertOk(
      "preview_order",
      (await client.callTool({
        name: "preview_order",
        arguments: {},
      })) as ToolResponse,
    );
    const confirmationId = String(preview.confirmation_id ?? "");
    console.log(
      `5. MCP preview_order -> ${JSON.stringify({
        confirmation_id: `${confirmationId.slice(0, 10)}...`,
        expires_at: preview.expires_at,
        eta_minutes: preview.eta_minutes,
        subtotal: preview.subtotal,
        delivery_fee: preview.delivery_fee,
        tax_amount: preview.tax_amount,
        total_amount: preview.total_amount,
        requires_high_value_ack: preview.requires_high_value_ack,
      })}`,
    );

    // 6. Place order
    const placed = assertOk(
      "place_order",
      (await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: confirmationId },
      })) as ToolResponse,
    );
    const orderId = String(placed.id ?? "");
    console.log(
      `6. MCP place_order -> ${JSON.stringify({
        id: orderId,
        status: placed.status,
        total_amount: placed.total_amount,
        can_cancel: placed.can_cancel,
      })}`,
    );

    // 7. Track order
    if (advanceClock) advanceClock(15_000);
    const tracked = assertOk(
      "track_order",
      (await client.callTool({
        name: "track_order",
        arguments: { order_id: orderId },
      })) as ToolResponse,
    );
    console.log(
      `7. MCP track_order${advanceClock ? " (+15s)" : ""} -> ${JSON.stringify({
        id: tracked.id,
        status: tracked.status,
        can_cancel: tracked.can_cancel,
      })}`,
    );

    // 8. Cancel order
    const cancelled = assertOk(
      "cancel_order",
      (await client.callTool({
        name: "cancel_order",
        arguments: { order_id: orderId, reason: "smoke test" },
      })) as ToolResponse,
    );
    console.log(
      `8. MCP cancel_order -> ${JSON.stringify({
        id: cancelled.id,
        status: cancelled.status,
        cancel_reason: cancelled.cancel_reason,
        can_cancel: cancelled.can_cancel,
      })}`,
    );
  } finally {
    await client.close();
  }
}

async function main(): Promise<void> {
  const remoteUrl = process.env.SMOKE_BASE_URL?.trim().replace(/\/$/, "");
  if (remoteUrl) {
    await runAgainst(remoteUrl);
    return;
  }

  console.log("No SMOKE_BASE_URL set; running against local in-process server + seeded PGlite...");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const { schema, seedCatalog } = await import("@twiggy/core");
  const { createApp } = await import("./app.js");

  const pglite = new PGlite();
  const ddb = drizzle(pglite, { schema });
  await migrate(ddb, { migrationsFolder: "../../packages/core/drizzle" });
  const db = ddb as unknown as import("@twiggy/core").DbClient;
  await seedCatalog(db, "../../data/1797832421911-twiggy_genie_v1/twiggy_genie_v1");

  let simNow = new Date("2026-12-26T20:00:00.000Z");
  const app = createApp({
    db,
    corsOrigins: ["*"],
    isProduction: false,
    sessionTtlHours: 24,
    evalTokenTtlHours: 24,
    evalTokenEnabled: true,
    evalTokenRateLimitMax: 30,
    evalTokenRateLimitWindowMs: 60_000,
    simStepSeconds: 15,
    now: () => simNow,
  });

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as { port: number }).port;

  try {
    await runAgainst(`http://127.0.0.1:${port}`, (ms) => {
      simNow = new Date(simNow.getTime() + ms);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pglite.close();
  }
}

main().catch((err) => {
  console.error("Smoke test failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
