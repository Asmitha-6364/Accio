import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { hashToken, orderConfirmations, orderItems, orders, schema, seedCatalog, type DbClient } from "@twiggy/core";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_FOLDER = path.resolve(__dirname, "../../../packages/core/drizzle");
const DATASET_DIR = path.resolve(
  __dirname,
  "../../../data/1797832421911-twiggy_genie_v1/twiggy_genie_v1",
);

async function setupServer(overrides?: {
  evalTokenEnabled?: boolean;
  evalTokenRateLimitMax?: number;
  evalTokenRateLimitWindowMs?: number;
}) {
  const pglite = new PGlite();
  const db = drizzle(pglite, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const typedDb = db as unknown as DbClient;
  await seedCatalog(typedDb, DATASET_DIR);

  const app = createApp({
    db: typedDb,
    corsOrigins: ["http://localhost:3000"],
    isProduction: false,
    sessionTtlHours: 24,
    evalTokenTtlHours: 24,
    evalTokenEnabled: overrides?.evalTokenEnabled ?? true,
    evalTokenRateLimitMax: overrides?.evalTokenRateLimitMax ?? 100,
    evalTokenRateLimitWindowMs: overrides?.evalTokenRateLimitWindowMs ?? 60_000,
  });

  return { pglite, db: typedDb, app };
}

describe("auth, eval token, and cross-user isolation HTTP API", () => {
  let ctx: Awaited<ReturnType<typeof setupServer>>;

  beforeAll(async () => {
    ctx = await setupServer();
  });

  afterAll(async () => {
    await ctx.pglite.close();
  });

  it("handles signup, login, profile update, API token lifecycle, and logout", async () => {
    const signupRes = await request(ctx.app).post("/api/auth/signup").send({
      email: "user.one@example.com",
      password: "secure-password-1",
      name: "User One",
      address: "12 Church Street",
      city: "Bengaluru",
      diet: "veg",
      allergens: ["peanuts"],
      default_budget: 350,
    });
    expect(signupRes.status).toBe(201);
    expect(signupRes.body.user.password_hash).toBeUndefined();
    expect(signupRes.body.user.allergens).toEqual(["peanut"]);
    const token = signupRes.body.token as string;

    const meRes = await request(ctx.app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe("user.one@example.com");

    const updateRes = await request(ctx.app)
      .put("/api/profile")
      .set("Authorization", `Bearer ${token}`)
      .send({ diet: "jain", default_budget: 600, allergens: ["dairy", "soy"] });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.user.diet).toBe("jain");
    expect(updateRes.body.user.default_budget).toBe(600);
    expect(updateRes.body.user.allergens).toEqual(["dairy", "soy"]);

    // Create a separate per-user API token and verify it works.
    const apiTokRes = await request(ctx.app)
      .post("/api/auth/tokens")
      .set("Authorization", `Bearer ${token}`)
      .send({ label: "Cursor MCP", ttl_hours: 12 });
    expect(apiTokRes.status).toBe(201);
    const apiToken = apiTokRes.body.token as string;

    const listRes = await request(ctx.app)
      .get("/api/auth/tokens")
      .set("Authorization", `Bearer ${token}`);
    expect(listRes.status).toBe(200);
    // Stored metadata must never expose plaintext token or tokenHash.
    expect(JSON.stringify(listRes.body)).not.toContain(apiToken);

    const mcpWithApiToken = await request(ctx.app)
      .post("/mcp")
      .set("Authorization", `Bearer ${apiToken}`)
      .send({});
    expect(mcpWithApiToken.status).toBe(200);
    expect(mcpWithApiToken.body.user_id).toBe(signupRes.body.user.id);

    // Logout revokes the session token.
    const logoutRes = await request(ctx.app)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${token}`);
    expect(logoutRes.status).toBe(200);

    const afterLogout = await request(ctx.app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);
    expect(afterLogout.status).toBe(401);
    expect(afterLogout.body.error.code).toBe("TOKEN_REVOKED");
  });

  it("POST /api/eval/token validates input, creates isolated fresh users, and works on /mcp", async () => {
    const invalidRes = await request(ctx.app).post("/api/eval/token").send({
      diet: "vegan",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });
    expect(invalidRes.status).toBe(400);
    expect(invalidRes.body.error.code).toBe("VALIDATION_ERROR");

    const extraFieldRes = await request(ctx.app).post("/api/eval/token").send({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
      is_admin: true,
    });
    expect(extraFieldRes.status).toBe(400);

    const tok1Res = await request(ctx.app).post("/api/eval/token").send({
      diet: "jain",
      allergens: ["peanuts"],
      city: "Mumbai",
      budget: 500,
    });
    const tok2Res = await request(ctx.app).post("/api/eval/token").send({
      diet: "jain",
      allergens: ["peanuts"],
      city: "Mumbai",
      budget: 500,
    });
    expect(tok1Res.status).toBe(201);
    expect(tok2Res.status).toBe(201);
    expect(Object.keys(tok1Res.body)).toEqual(["token"]);
    expect(tok1Res.body.token).not.toBe(tok2Res.body.token);

    const mcp1 = await request(ctx.app)
      .post("/mcp")
      .set("Authorization", `Bearer ${tok1Res.body.token}`)
      .send({});
    const mcp2 = await request(ctx.app)
      .post("/mcp")
      .set("Authorization", `Bearer ${tok2Res.body.token}`)
      .send({});
    expect(mcp1.status).toBe(200);
    expect(mcp2.status).toBe(200);
    expect(mcp1.body.user_id).not.toBe(mcp2.body.user_id);
    expect(mcp1.body.diet).toBe("jain");
    expect(mcp1.body.allergens).toEqual(["peanut"]);
    expect(mcp1.body.city).toBe("Mumbai");

    // Unauthenticated /mcp call is rejected.
    const unauthMcp = await request(ctx.app).post("/mcp").send({});
    expect(unauthMcp.status).toBe(401);
  });

  it("enforces strict cross-user isolation on carts, orders, profile, and tokens", async () => {
    const userARes = await request(ctx.app).post("/api/auth/signup").send({
      email: "alice.iso@example.com",
      password: "password-alice-1",
      name: "Alice Iso",
      address: "Alice Address",
      city: "Bengaluru",
      diet: "veg",
      allergens: ["peanut"],
      default_budget: 400,
    });
    const userBRes = await request(ctx.app).post("/api/auth/signup").send({
      email: "bob.iso@example.com",
      password: "password-bob-1",
      name: "Bob Iso",
      address: "Bob Address",
      city: "Delhi",
      diet: "nonveg",
      allergens: [],
      default_budget: 900,
    });

    const tokenA = userARes.body.token as string;
    const tokenB = userBRes.body.token as string;
    const userBId = userBRes.body.user.id as string;

    // Bob adds D0001 to his cart.
    const bobAdd = await request(ctx.app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ dish_id: "D0001", quantity: 3 });
    expect(bobAdd.status).toBe(200);
    expect(bobAdd.body.cart.items[0].quantity).toBe(3);

    // Alice cannot read, update, or delete Bob's cart item.
    const aliceCart = await request(ctx.app)
      .get("/api/cart")
      .set("Authorization", `Bearer ${tokenA}`);
    expect(aliceCart.status).toBe(200);
    expect(aliceCart.body.cart.items).toHaveLength(0);

    const alicePatch = await request(ctx.app)
      .patch("/api/cart/items/D0001")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ quantity: 1 });
    expect(alicePatch.status).toBe(404);

    const aliceDelete = await request(ctx.app)
      .delete("/api/cart/items/D0001")
      .set("Authorization", `Bearer ${tokenA}`);
    expect(aliceDelete.status).toBe(404);

    // Bob's cart is untouched.
    const bobCartAfter = await request(ctx.app)
      .get("/api/cart")
      .set("Authorization", `Bearer ${tokenB}`);
    expect(bobCartAfter.body.cart.items[0].quantity).toBe(3);

    // Seed an order for Bob directly in DB.
    const cfmRows = await ctx.db
      .insert(orderConfirmations)
      .values({
        tokenHash: hashToken("cfm_http_iso_bob"),
        userId: userBId,
        cartId: bobAdd.body.cart.id,
        restaurantId: "R001",
        cartSnapshot: { items: [{ dishId: "D0001", quantity: 3 }] },
        snapshotHash: "b".repeat(64),
        deliveryAddress: "Bob Address",
        deliveryLat: 28.6139,
        deliveryLng: 77.209,
        subtotal: 1029,
        deliveryFee: 25,
        taxAmount: 51,
        totalAmount: 1105,
        requiresHighValueAck: false,
        expiresAt: new Date(Date.now() + 300_000),
        usedAt: new Date(),
      })
      .returning();

    await ctx.db.insert(orders).values({
      id: "ORD-HTTP-BOB-1",
      userId: userBId,
      restaurantId: "R001",
      confirmationId: cfmRows[0]!.id,
      status: "PLACED",
      deliveryAddress: "Bob Address",
      deliveryLat: 28.6139,
      deliveryLng: 77.209,
      etaMinutes: 30,
      subtotal: 1029,
      deliveryFee: 25,
      taxAmount: 51,
      totalAmount: 1105,
    });
    await ctx.db.insert(orderItems).values({
      orderId: "ORD-HTTP-BOB-1",
      dishId: "D0001",
      dishNameSnapshot: "Mysore Masala Dosa",
      unitPriceSnapshot: 343,
      quantity: 3,
      lineTotal: 1029,
    });

    // Alice cannot list, read, or cancel Bob's order.
    const aliceOrders = await request(ctx.app)
      .get("/api/orders")
      .set("Authorization", `Bearer ${tokenA}`);
    expect(aliceOrders.status).toBe(200);
    expect(aliceOrders.body.orders).toHaveLength(0);

    const aliceGetOrder = await request(ctx.app)
      .get("/api/orders/ORD-HTTP-BOB-1")
      .set("Authorization", `Bearer ${tokenA}`);
    expect(aliceGetOrder.status).toBe(404);

    const aliceCancelOrder = await request(ctx.app)
      .post("/api/orders/ORD-HTTP-BOB-1/cancel")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ reason: "trying to cancel bob order" });
    expect(aliceCancelOrder.status).toBe(404);

    // Bob's order is still PLACED.
    const bobOrder = await request(ctx.app)
      .get("/api/orders/ORD-HTTP-BOB-1")
      .set("Authorization", `Bearer ${tokenB}`);
    expect(bobOrder.status).toBe(200);
    expect(bobOrder.body.order.status).toBe("PLACED");

    // Alice cannot revoke Bob's API token.
    const bobTok = await request(ctx.app)
      .post("/api/auth/tokens")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ label: "Bob Key" });
    const aliceRevokeBob = await request(ctx.app)
      .delete(`/api/auth/tokens/${bobTok.body.id}`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(aliceRevokeBob.status).toBe(404);

    const bobMe = await request(ctx.app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${bobTok.body.token}`);
    expect(bobMe.status).toBe(200);

    // Updating Alice's profile does not affect Bob's profile.
    await request(ctx.app)
      .put("/api/profile")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ address: "New Alice Home" });
    expect(bobMe.body.user.address).toBe("Bob Address");
  });

  it("rate limits POST /api/eval/token via Postgres bucket and respects disabled flag", async () => {
    const limited = await setupServer({
      evalTokenRateLimitMax: 2,
      evalTokenRateLimitWindowMs: 60_000,
    });
    try {
      const payload = { diet: "veg", allergens: [], city: "Pune", budget: 300 };
      const r1 = await request(limited.app).post("/api/eval/token").send(payload);
      const r2 = await request(limited.app).post("/api/eval/token").send(payload);
      const r3 = await request(limited.app).post("/api/eval/token").send(payload);

      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);
      expect(r3.status).toBe(429);
      expect(r3.body.error.code).toBe("RATE_LIMIT_EXCEEDED");
      expect(r3.headers["retry-after"]).toBeDefined();
    } finally {
      await limited.pglite.close();
    }

    const disabled = await setupServer({ evalTokenEnabled: false });
    try {
      const res = await request(disabled.app)
        .post("/api/eval/token")
        .send({ diet: "veg", allergens: [], city: "Pune" });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("EVAL_TOKEN_DISABLED");
    } finally {
      await disabled.pglite.close();
    }
  });
});
