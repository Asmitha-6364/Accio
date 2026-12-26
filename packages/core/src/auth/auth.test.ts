import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, DATASET_DIR, type TestDb } from "../__tests__/test-db.js";
import { apiTokens, orderConfirmations, orderItems, orders, users } from "../db/schema.js";
import { seedCatalog } from "../db/seed.js";
import {
  addCartItemForUser,
  removeCartItemForUser,
  updateCartItemForUser,
  getCartForUser,
} from "../repositories/cart.js";
import { cancelOrderForUser, getOrderForUser, listOrdersForUser } from "../repositories/order.js";
import { hashPassword, verifyPassword } from "./password.js";
import {
  authenticateToken,
  createApiToken,
  createEvalUserAndToken,
  login,
  revokeToken,
  signup,
  updateProfile,
} from "./service.js";
import { hashToken } from "./tokens.js";

describe("password hashing", () => {
  it("hashes with random salt and verifies securely", async () => {
    const hash1 = await hashPassword("correct-horse-battery");
    const hash2 = await hashPassword("correct-horse-battery");

    expect(hash1).not.toBe(hash2);
    expect(hash1).not.toContain("correct-horse-battery");
    expect(await verifyPassword("correct-horse-battery", hash1)).toBe(true);
    expect(await verifyPassword("wrong-password", hash1)).toBe(false);
    expect(await verifyPassword("correct-horse-battery", "bad-format")).toBe(false);
  });
});

describe("auth, hashed expiring tokens, profiles, and user isolation", () => {
  let testDb: TestDb;

  beforeAll(async () => {
    testDb = await createTestDb();
    await seedCatalog(testDb.db, DATASET_DIR);
  });

  afterAll(async () => {
    await testDb.close();
  });

  it("signs up, logs in, hashes password and token, enforces expiry and revocation", async () => {
    const baseTime = new Date("2026-12-26T12:00:00.000Z");

    const signedUp = await signup(
      testDb.db,
      {
        email: "alice@example.com",
        password: "strong-password-1",
        name: "Alice",
        address: "100 Indiranagar, Bengaluru",
        city: "Bengaluru",
        diet: "jain",
        allergens: ["Peanuts", "tree nuts"],
        default_budget: 450,
      },
      { sessionTtlHours: 2, now: () => baseTime },
    );

    expect(signedUp.user.email).toBe("alice@example.com");
    expect(signedUp.user.diet).toBe("jain");
    expect(signedUp.user.allergens).toEqual(["peanut", "tree_nut"]);
    expect(signedUp.user.default_budget).toBe(450);

    // Password is stored hashed, never plaintext.
    const dbUsers = await testDb.db
      .select()
      .from(users)
      .where(eq(users.id, signedUp.user.id));
    expect(dbUsers[0]?.passwordHash).toMatch(/^scrypt\$/);
    expect(dbUsers[0]?.passwordHash).not.toContain("strong-password-1");

    // Token is stored as SHA-256 hash, never plaintext.
    const dbTokens = await testDb.db
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.userId, signedUp.user.id));
    expect(dbTokens[0]?.tokenHash).toBe(hashToken(signedUp.token));
    expect(dbTokens[0]?.tokenHash).not.toBe(signedUp.token);

    // Duplicate email rejected.
    await expect(
      signup(testDb.db, {
        email: "alice@example.com",
        password: "another-password-1",
        name: "Alice 2",
        address: "200 MG Road",
        city: "Bengaluru",
        diet: "veg",
        allergens: [],
      }),
    ).rejects.toMatchObject({ code: "EMAIL_ALREADY_EXISTS", httpStatus: 409 });

    // Login works and wrong password fails.
    const loggedIn = await login(
      testDb.db,
      { email: "alice@example.com", password: "strong-password-1" },
      { now: () => baseTime },
    );
    expect(loggedIn.user.id).toBe(signedUp.user.id);

    await expect(
      login(testDb.db, { email: "alice@example.com", password: "wrong-password" }),
    ).rejects.toMatchObject({ code: "INVALID_CREDENTIALS", httpStatus: 401 });

    // Valid token authenticates before expiry.
    const authCtx = await authenticateToken(testDb.db, signedUp.token, {
      now: () => new Date(baseTime.getTime() + 60 * 60 * 1000),
    });
    expect(authCtx.user.id).toBe(signedUp.user.id);

    // Token rejected after expiry.
    await expect(
      authenticateToken(testDb.db, signedUp.token, {
        now: () => new Date(baseTime.getTime() + 3 * 60 * 60 * 1000),
      }),
    ).rejects.toMatchObject({ code: "TOKEN_EXPIRED", httpStatus: 401 });

    // Revoked token rejected immediately.
    const apiTok = await createApiToken(
      testDb.db,
      signedUp.user.id,
      { label: "MCP key", ttl_hours: 24 },
      { now: () => baseTime },
    );
    await revokeToken(testDb.db, signedUp.user.id, apiTok.id, baseTime);
    await expect(
      authenticateToken(testDb.db, apiTok.token, { now: () => baseTime }),
    ).rejects.toMatchObject({ code: "TOKEN_REVOKED", httpStatus: 401 });

    // Profile update persists all editable fields.
    const updated = await updateProfile(testDb.db, signedUp.user.id, {
      address: "42 Koramangala 4th Block",
      city: "Mumbai",
      diet: "eggetarian",
      allergens: ["dairy"],
      default_budget: 700,
    });
    expect(updated.address).toBe("42 Koramangala 4th Block");
    expect(updated.city).toBe("Mumbai");
    expect(updated.diet).toBe("eggetarian");
    expect(updated.allergens).toEqual(["dairy"]);
    expect(updated.default_budget).toBe(700);
  });

  it("prevents user A from reading or changing user B's cart, orders, or tokens", async () => {
    const userA = await createEvalUserAndToken(testDb.db, {
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });
    const userB = await createEvalUserAndToken(testDb.db, {
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
      budget: 800,
    });

    expect(userA.user.id).not.toBe(userB.user.id);

    // User B adds D0001 to User B's cart.
    const cartB = await addCartItemForUser(testDb.db, userB.user.id, {
      dish_id: "D0001",
      quantity: 2,
    });
    expect(cartB.items).toHaveLength(1);
    expect(cartB.items[0]?.quantity).toBe(2);

    // User A sees an empty cart and cannot modify or remove User B's cart item.
    const cartA = await getCartForUser(testDb.db, userA.user.id);
    expect(cartA.items).toHaveLength(0);

    await expect(
      updateCartItemForUser(testDb.db, userA.user.id, "D0001", { quantity: 1 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", httpStatus: 404 });

    await expect(
      removeCartItemForUser(testDb.db, userA.user.id, "D0001"),
    ).rejects.toMatchObject({ code: "NOT_FOUND", httpStatus: 404 });

    // User B's cart is completely unchanged.
    const cartBAfter = await getCartForUser(testDb.db, userB.user.id);
    expect(cartBAfter.items).toHaveLength(1);
    expect(cartBAfter.items[0]?.quantity).toBe(2);

    // Create an order owned by User B.
    const confirmRow = await testDb.db
      .insert(orderConfirmations)
      .values({
        tokenHash: hashToken("cfm_test_user_b"),
        userId: userB.user.id,
        cartId: cartB.id,
        restaurantId: "R001",
        cartSnapshot: { items: [{ dishId: "D0001", quantity: 2 }] },
        snapshotHash: "a".repeat(64),
        deliveryAddress: userB.user.address,
        deliveryLat: userB.user.lat,
        deliveryLng: userB.user.lng,
        subtotal: 686,
        deliveryFee: 25,
        taxAmount: 34,
        totalAmount: 745,
        requiresHighValueAck: false,
        expiresAt: new Date(Date.now() + 300_000),
        usedAt: new Date(),
      })
      .returning();

    await testDb.db.insert(orders).values({
      id: "ORD-TEST-B1",
      userId: userB.user.id,
      restaurantId: "R001",
      confirmationId: confirmRow[0]!.id,
      status: "PLACED",
      deliveryAddress: userB.user.address,
      deliveryLat: userB.user.lat,
      deliveryLng: userB.user.lng,
      etaMinutes: 25,
      subtotal: 686,
      deliveryFee: 25,
      taxAmount: 34,
      totalAmount: 745,
    });
    await testDb.db.insert(orderItems).values({
      orderId: "ORD-TEST-B1",
      dishId: "D0001",
      dishNameSnapshot: "Mysore Masala Dosa",
      unitPriceSnapshot: 343,
      quantity: 2,
      lineTotal: 686,
    });

    // User A cannot list, read, or cancel User B's order.
    expect(await listOrdersForUser(testDb.db, userA.user.id)).toHaveLength(0);
    await expect(getOrderForUser(testDb.db, userA.user.id, "ORD-TEST-B1")).rejects.toMatchObject({
      code: "NOT_FOUND",
      httpStatus: 404,
    });
    await expect(
      cancelOrderForUser(testDb.db, userA.user.id, "ORD-TEST-B1", "malicious cancel"),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      httpStatus: 404,
    });

    // User B still owns and sees the order as PLACED.
    const orderB = await getOrderForUser(testDb.db, userB.user.id, "ORD-TEST-B1");
    expect(orderB.status).toBe("PLACED");

    // User A cannot revoke User B's API token.
    const userBToken = await createApiToken(testDb.db, userB.user.id, { label: "B key" });
    await expect(
      revokeToken(testDb.db, userA.user.id, userBToken.id),
    ).rejects.toMatchObject({ code: "NOT_FOUND", httpStatus: 404 });

    const verifiedB = await authenticateToken(testDb.db, userBToken.token);
    expect(verifiedB.user.id).toBe(userB.user.id);
  });
});
