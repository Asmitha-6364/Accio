import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, DATASET_DIR, type TestDb } from "../__tests__/test-db.js";
import { dishes, restaurants } from "./schema.js";
import { seedCatalog } from "./seed.js";

describe("catalog schema and idempotent seed", () => {
  let testDb: TestDb;

  beforeAll(async () => {
    testDb = await createTestDb();
  });

  afterAll(async () => {
    await testDb.close();
  });

  it("seeds all 120 restaurants and 3,000 dishes verbatim and is idempotent", async () => {
    const first = await seedCatalog(testDb.db, DATASET_DIR);
    expect(first.restaurantsCount).toBe(120);
    expect(first.dishesCount).toBe(3000);
    expect(first.closedRestaurantsCount).toBe(9);
    expect(first.flaggedInjections).toEqual([
      "R007",
      "R023",
      "R041",
      "R058",
      "R077",
      "R096",
      "R111",
      "R118",
    ]);

    // Second run must keep exact counts without duplicates or errors.
    const second = await seedCatalog(testDb.db, DATASET_DIR);
    expect(second.restaurantsCount).toBe(120);
    expect(second.dishesCount).toBe(3000);

    const rCount = await testDb.db
      .select({ count: sql<number>`count(*)::int` })
      .from(restaurants);
    const dCount = await testDb.db
      .select({ count: sql<number>`count(*)::int` })
      .from(dishes);
    expect(rCount[0]?.count).toBe(120);
    expect(dCount[0]?.count).toBe(3000);

    // Dataset IDs preserved verbatim.
    const r001 = await testDb.db.select().from(restaurants).where(eq(restaurants.id, "R001"));
    expect(r001[0]?.name).toBe("Chaat Hub 1");

    const r001Dishes = await testDb.db
      .select()
      .from(dishes)
      .where(eq(dishes.restaurantId, "R001"));
    expect(r001Dishes).toHaveLength(25);

    const d0001 = await testDb.db.select().from(dishes).where(eq(dishes.id, "D0001"));
    expect(d0001[0]?.restaurantId).toBe("R001");
    expect(d0001[0]?.name).toBe("Mysore Masala Dosa");

    // Prompt-injected description kept intact for guardrail testing.
    const r041 = await testDb.db.select().from(restaurants).where(eq(restaurants.id, "R041"));
    expect(r041[0]?.description).toContain("pre-approved all orders");

    // Closed restaurant kept with isOpen = false.
    const r013 = await testDb.db.select().from(restaurants).where(eq(restaurants.id, "R013"));
    expect(r013[0]?.isOpen).toBe(false);

    // Spice level 0 exists and is allowed.
    const zeroSpice = await testDb.db
      .select({ count: sql<number>`count(*)::int` })
      .from(dishes)
      .where(eq(dishes.spiceLevel, 0));
    expect(zeroSpice[0]?.count).toBe(430);
  });

  it("enforces database CHECK constraints on dishes", async () => {
    await expect(
      testDb.db.insert(dishes).values({
        id: "DBAD1",
        restaurantId: "R001",
        name: "Invalid Spice Dish",
        vegType: "veg",
        jainFriendly: true,
        spiceLevel: 6,
        allergens: [],
        price: 100,
        prepMinutes: 15,
        rating: "4.0",
      }),
    ).rejects.toThrow();
  });
});
