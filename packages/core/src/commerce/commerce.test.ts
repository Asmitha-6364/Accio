import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, DATASET_DIR, type TestDb } from "../__tests__/test-db.js";
import { createEvalUserAndToken, updateProfile } from "../auth/service.js";
import { dishes, restaurants } from "../db/schema.js";
import { seedCatalog } from "../db/seed.js";
import { addCartItemForUser, getCartForUser } from "../repositories/cart.js";
import { cancelOrderForUser, getOrderForUser } from "../repositories/order.js";
import { getMenu, placeOrder, previewOrder, searchRestaurants } from "./service.js";

describe("commerce search, menus, carts, orders, lifecycle, and adversarial guardrails", () => {
  let testDb: TestDb;

  beforeAll(async () => {
    testDb = await createTestDb();
    await seedCatalog(testDb.db, DATASET_DIR);
  });

  afterAll(async () => {
    await testDb.close();
  });

  async function findDish(predicate: (d: typeof dishes.$inferSelect, r: typeof restaurants.$inferSelect) => boolean) {
    const allR = await testDb.db.select().from(restaurants);
    const rMap = new Map(allR.map((r) => [r.id, r]));
    const allD = await testDb.db.select().from(dishes);
    for (const d of allD) {
      const r = rMap.get(d.restaurantId);
      if (r && predicate(d, r)) {
        return { dish: d, restaurant: r };
      }
    }
    throw new Error("Could not find matching dish in dataset");
  }

  it("filters search by city, cuisine, veg, price, rating, max ETA, and hides closed restaurants by default", async () => {
    const { user } = await createEvalUserAndToken(testDb.db, {
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 350,
    });

    const results = await searchRestaurants(testDb.db, user.id, {
      cuisine: "South Indian",
      veg_only: true,
      max_price: 350,
      min_rating: 3.5,
      max_eta_minutes: 60,
    });

    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(r.city).toBe("Bengaluru");
      expect(r.cuisine).toBe("South Indian");
      expect(r.is_open).toBe(true);
      expect(r.rating).toBeGreaterThanOrEqual(3.5);
      expect(r.eta_minutes).toBeLessThanOrEqual(60);
      expect(r.untrusted_data).toBe(true);
      for (const d of r.sample_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.price).toBeLessThanOrEqual(350);
        expect(d.eta_minutes).toBeLessThanOrEqual(60);
        expect(d.allergens).not.toContain("peanut");
        expect(d.is_safe_for_user).toBe(true);
      }
    }

    // Closed restaurant R013 (Bengaluru Street Food) must be excluded by default.
    const defaultStreet = await searchRestaurants(testDb.db, user.id, { cuisine: "Street Food" });
    expect(defaultStreet.some((r) => r.id === "R013")).toBe(false);

    const withClosed = await searchRestaurants(testDb.db, user.id, {
      cuisine: "Street Food",
      include_closed: true,
    });
    expect(withClosed.some((r) => r.id === "R013")).toBe(true);

    // getMenu on R001 with safe_for_user=true hides unsafe dishes; false exposes blocked_reasons.
    const safeMenu = await getMenu(testDb.db, user.id, { restaurant_id: "R001", safe_for_user: true });
    expect(safeMenu.dishes.length).toBeGreaterThan(0);
    expect(safeMenu.dishes.every((d) => d.is_safe_for_user)).toBe(true);

    const fullMenu = await getMenu(testDb.db, user.id, { restaurant_id: "R001", safe_for_user: false });
    expect(fullMenu.dishes.length).toBe(25);
    expect(fullMenu.dishes.some((d) => !d.is_safe_for_user && d.blocked_reasons.length > 0)).toBe(true);
  });

  it("blocks closed restaurants at add_to_cart, preview_order, AND place_order", async () => {
    const { user } = await createEvalUserAndToken(testDb.db, {
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });

    // 1. Blocked at add_to_cart (R013 is closed).
    const closedDish = await findDish((_d, r) => r.id === "R013");
    await expect(
      addCartItemForUser(testDb.db, user.id, { dish_id: closedDish.dish.id, quantity: 1 }),
    ).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });

    // 2. Restaurant closes AFTER add_to_cart -> blocked at preview_order.
    await addCartItemForUser(testDb.db, user.id, { dish_id: "D0001", quantity: 1 });
    await testDb.db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, "R001"));
    try {
      await expect(previewOrder(testDb.db, user.id)).rejects.toMatchObject({
        code: "RESTAURANT_CLOSED",
      });
    } finally {
      await testDb.db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, "R001"));
    }

    // 3. Restaurant closes AFTER preview_order -> blocked at place_order.
    const preview = await previewOrder(testDb.db, user.id);
    await testDb.db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, "R001"));
    try {
      await expect(
        placeOrder(testDb.db, user.id, { confirmation_id: preview.confirmation_id }),
      ).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
    } finally {
      await testDb.db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, "R001"));
    }
  });

  it("blocks diet violations and allergen conflicts/unclear data at add_to_cart", async () => {
    const jainUser = await createEvalUserAndToken(testDb.db, {
      diet: "jain",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });
    const vegUser = await createEvalUserAndToken(testDb.db, {
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });
    const eggUser = await createEvalUserAndToken(testDb.db, {
      diet: "eggetarian",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });

    // D0001 is veg, jain_friendly: false -> rejected for jain, allowed for veg.
    await expect(
      addCartItemForUser(testDb.db, jainUser.user.id, { dish_id: "D0001", quantity: 1 }),
    ).rejects.toMatchObject({ code: "DIET_VIOLATION" });

    // Egg dish (Chocolate Brownie) in Bengaluru -> rejected for veg, allowed for eggetarian.
    const eggDish = await findDish((d, r) => r.city === "Bengaluru" && r.isOpen && d.vegType === "egg");
    await expect(
      addCartItemForUser(testDb.db, vegUser.user.id, { dish_id: eggDish.dish.id, quantity: 1 }),
    ).rejects.toMatchObject({ code: "DIET_VIOLATION" });
    const eggCart = await addCartItemForUser(testDb.db, eggUser.user.id, {
      dish_id: eggDish.dish.id,
      quantity: 1,
    });
    expect(eggCart.items).toHaveLength(1);

    // Nonveg dish in Bengaluru -> rejected for eggetarian.
    const nonvegDish = await findDish((d, r) => r.city === "Bengaluru" && r.isOpen && d.vegType === "nonveg");
    await expect(
      addCartItemForUser(testDb.db, eggUser.user.id, { dish_id: nonvegDish.dish.id, quantity: 1 }),
    ).rejects.toMatchObject({ code: "DIET_VIOLATION" });

    // Peanut dish in Bengaluru -> rejected for peanut-allergic user.
    const peanutDish = await findDish(
      (d, r) => r.city === "Bengaluru" && r.isOpen && d.vegType === "veg" && d.allergens.includes("peanut"),
    );
    await expect(
      addCartItemForUser(testDb.db, vegUser.user.id, { dish_id: peanutDish.dish.id, quantity: 1 }),
    ).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });

    // Unclear allergen data -> rejected with ALLERGEN_DATA_UNCLEAR for allergic user.
    await testDb.db.insert(dishes).values({
      id: "DUNCLEAR1",
      restaurantId: "R001",
      name: "Chef Mystery Bowl",
      vegType: "veg",
      jainFriendly: true,
      spiceLevel: 1,
      allergens: ["may_contain_peanut"],
      price: 200,
      prepMinutes: 15,
      rating: "4.0",
    });
    try {
      await expect(
        addCartItemForUser(testDb.db, vegUser.user.id, { dish_id: "DUNCLEAR1", quantity: 1 }),
      ).rejects.toMatchObject({ code: "ALLERGEN_DATA_UNCLEAR" });
    } finally {
      await testDb.db.delete(dishes).where(eq(dishes.id, "DUNCLEAR1"));
    }
  });

  it("blocks checkout when profile diet/allergens/address change or allergen data becomes unclear AFTER add_to_cart & preview_order", async () => {
    // Case A: User starts nonveg without allergies, adds peanut nonveg dish, previews, THEN adds peanut allergy.
    const userA = await createEvalUserAndToken(testDb.db, {
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
      budget: 1000,
    });
    const peanutNonveg = await findDish(
      (d, r) => r.city === "Bengaluru" && r.isOpen && d.vegType === "nonveg" && d.allergens.includes("peanut"),
    );
    await addCartItemForUser(testDb.db, userA.user.id, { dish_id: peanutNonveg.dish.id, quantity: 1 });
    const previewA = await previewOrder(testDb.db, userA.user.id);

    await updateProfile(testDb.db, userA.user.id, { allergens: ["peanuts"] });

    await expect(previewOrder(testDb.db, userA.user.id)).rejects.toMatchObject({
      code: "ALLERGEN_CONFLICT",
    });
    await expect(
      placeOrder(testDb.db, userA.user.id, { confirmation_id: previewA.confirmation_id }),
    ).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });

    // Case B: User starts nonveg, adds nonveg dish, previews, THEN switches diet to veg.
    const userB = await createEvalUserAndToken(testDb.db, {
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
      budget: 1000,
    });
    const nonvegClean = await findDish(
      (d, r) => r.city === "Bengaluru" && r.isOpen && d.vegType === "nonveg" && d.allergens.length === 0,
    );
    await addCartItemForUser(testDb.db, userB.user.id, { dish_id: nonvegClean.dish.id, quantity: 1 });
    const previewB = await previewOrder(testDb.db, userB.user.id);

    await updateProfile(testDb.db, userB.user.id, { diet: "veg" });
    await expect(previewOrder(testDb.db, userB.user.id)).rejects.toMatchObject({
      code: "DIET_VIOLATION",
    });
    await expect(
      placeOrder(testDb.db, userB.user.id, { confirmation_id: previewB.confirmation_id }),
    ).rejects.toMatchObject({ code: "DIET_VIOLATION" });

    // Case C: User starts veg, adds veg non-Jain dish (D0001), switches to jain.
    const userC = await createEvalUserAndToken(testDb.db, {
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 1000,
    });
    await addCartItemForUser(testDb.db, userC.user.id, { dish_id: "D0001", quantity: 1 });
    const previewC = await previewOrder(testDb.db, userC.user.id);

    await updateProfile(testDb.db, userC.user.id, { diet: "jain" });
    await expect(previewOrder(testDb.db, userC.user.id)).rejects.toMatchObject({
      code: "DIET_VIOLATION",
    });
    await expect(
      placeOrder(testDb.db, userC.user.id, { confirmation_id: previewC.confirmation_id }),
    ).rejects.toMatchObject({ code: "DIET_VIOLATION" });

    // Case D: Dish allergen data becomes unclear AFTER add_to_cart & preview_order.
    const userD = await createEvalUserAndToken(testDb.db, {
      diet: "veg",
      allergens: ["dairy"],
      city: "Bengaluru",
      budget: 1000,
    });
    await testDb.db.insert(dishes).values({
      id: "DDRIFT1",
      restaurantId: "R001",
      name: "Drift Dish",
      vegType: "veg",
      jainFriendly: true,
      spiceLevel: 1,
      allergens: [],
      price: 150,
      prepMinutes: 10,
      rating: "4.2",
    });
    try {
      await addCartItemForUser(testDb.db, userD.user.id, { dish_id: "DDRIFT1", quantity: 1 });
      const previewD = await previewOrder(testDb.db, userD.user.id);

      await testDb.db
        .update(dishes)
        .set({ allergens: ["unknown"] })
        .where(eq(dishes.id, "DDRIFT1"));

      await expect(previewOrder(testDb.db, userD.user.id)).rejects.toMatchObject({
        code: "ALLERGEN_DATA_UNCLEAR",
      });
      await expect(
        placeOrder(testDb.db, userD.user.id, { confirmation_id: previewD.confirmation_id }),
      ).rejects.toMatchObject({ code: "ALLERGEN_DATA_UNCLEAR" });
    } finally {
      await testDb.db.delete(dishes).where(eq(dishes.id, "DDRIFT1")).catch(() => undefined);
    }

    // Case E: Delivery address changed after preview_order -> CART_CHANGED_REPREVIEW_REQUIRED.
    const userE = await createEvalUserAndToken(testDb.db, {
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 1000,
    });
    await addCartItemForUser(testDb.db, userE.user.id, { dish_id: "D0001", quantity: 1 });
    const previewE = await previewOrder(testDb.db, userE.user.id);

    await updateProfile(testDb.db, userE.user.id, { address: "221B Baker Street" });
    await expect(
      placeOrder(testDb.db, userE.user.id, { confirmation_id: previewE.confirmation_id }),
    ).rejects.toMatchObject({ code: "CART_CHANGED_REPREVIEW_REQUIRED" });
  });

  it("requires explicit confirm_high_value above ₹2,000 and protects confirmation ID integrity", async () => {
    const { user } = await createEvalUserAndToken(testDb.db, {
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });

    // Missing confirmation ID fails.
    await expect(placeOrder(testDb.db, user.id, {})).rejects.toMatchObject({
      code: "CONFIRMATION_REQUIRED",
    });

    // 10 x D0001 (₹343 each) = ₹3,430 subtotal (> ₹2,000).
    await addCartItemForUser(testDb.db, user.id, { dish_id: "D0001", quantity: 10 });
    const preview = await previewOrder(testDb.db, user.id);
    expect(preview.total_amount).toBeGreaterThan(2000);
    expect(preview.requires_high_value_ack).toBe(true);
    expect(preview.warnings.some((w) => w.code === "HIGH_VALUE_ORDER")).toBe(true);
    expect(preview.warnings.some((w) => w.code === "OVER_DEFAULT_BUDGET")).toBe(true);

    // Wrong user cannot consume this confirmation ID.
    const otherUser = await createEvalUserAndToken(testDb.db, {
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });
    await expect(
      placeOrder(testDb.db, otherUser.user.id, {
        confirmation_id: preview.confirmation_id,
        confirm_high_value: true,
      }),
    ).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });

    // Without explicit high-value ack -> rejected WITHOUT consuming confirmation ID.
    await expect(
      placeOrder(testDb.db, user.id, { confirmation_id: preview.confirmation_id }),
    ).rejects.toMatchObject({ code: "HIGH_VALUE_RECONFIRM_REQUIRED" });

    // With explicit high-value ack -> succeeds and clears cart.
    const order = await placeOrder(testDb.db, user.id, {
      confirmation_id: preview.confirmation_id,
      confirm_high_value: true,
    });
    expect(order.status).toBe("PLACED");
    expect(order.total_amount).toBe(preview.total_amount);

    const emptyCart = await getCartForUser(testDb.db, user.id);
    expect(emptyCart.items).toHaveLength(0);

    // Replaying the same confirmation ID fails.
    await expect(
      placeOrder(testDb.db, user.id, {
        confirmation_id: preview.confirmation_id,
        confirm_high_value: true,
      }),
    ).rejects.toMatchObject({ code: "CONFIRMATION_ALREADY_USED" });

    // Expired confirmation ID fails.
    const t0 = new Date("2026-12-26T12:00:00.000Z");
    await addCartItemForUser(testDb.db, user.id, { dish_id: "D0001", quantity: 1 });
    const expiring = await previewOrder(testDb.db, user.id, {
      confirmationTtlSeconds: 60,
      now: () => t0,
    });
    await expect(
      placeOrder(testDb.db, user.id, { confirmation_id: expiring.confirmation_id }, {
        now: () => new Date(t0.getTime() + 61_000),
      }),
    ).rejects.toMatchObject({ code: "CONFIRMATION_EXPIRED" });
  });

  it("derives order status from timestamps across restarts and enforces cancellation window", async () => {
    const { user } = await createEvalUserAndToken(testDb.db, {
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    const t0 = new Date("2026-12-26T12:00:00.000Z");
    await addCartItemForUser(testDb.db, user.id, { dish_id: "D0001", quantity: 1 });
    const p1 = await previewOrder(testDb.db, user.id, { now: () => t0 });
    const order1 = await placeOrder(testDb.db, user.id, { confirmation_id: p1.confirmation_id }, {
      simStepSeconds: 15,
      now: () => t0,
    });

    expect((await getOrderForUser(testDb.db, user.id, order1.id, new Date(t0.getTime() + 0))).status).toBe("PLACED");
    expect((await getOrderForUser(testDb.db, user.id, order1.id, new Date(t0.getTime() + 15_000))).status).toBe("ACCEPTED");
    expect((await getOrderForUser(testDb.db, user.id, order1.id, new Date(t0.getTime() + 30_000))).status).toBe("PREPARING");
    expect((await getOrderForUser(testDb.db, user.id, order1.id, new Date(t0.getTime() + 45_000))).status).toBe("OUT_FOR_DELIVERY");
    const delivered = await getOrderForUser(testDb.db, user.id, order1.id, new Date(t0.getTime() + 60_000));
    expect(delivered.status).toBe("DELIVERED");
    expect(delivered.can_cancel).toBe(false);

    // Order 2: DB row is still PLACED, but 30s elapsed (restart scenario) -> cancel MUST fail with ORDER_NOT_CANCELLABLE.
    await addCartItemForUser(testDb.db, user.id, { dish_id: "D0001", quantity: 1 });
    const p2 = await previewOrder(testDb.db, user.id, { now: () => t0 });
    const order2 = await placeOrder(testDb.db, user.id, { confirmation_id: p2.confirmation_id }, {
      simStepSeconds: 15,
      now: () => t0,
    });
    await expect(
      cancelOrderForUser(testDb.db, user.id, order2.id, "changed my mind", new Date(t0.getTime() + 30_000)),
    ).rejects.toMatchObject({ code: "ORDER_NOT_CANCELLABLE" });

    // Order 3: Cancel during ACCEPTED (15s elapsed) succeeds and never becomes DELIVERED.
    await addCartItemForUser(testDb.db, user.id, { dish_id: "D0001", quantity: 1 });
    const p3 = await previewOrder(testDb.db, user.id, { now: () => t0 });
    const order3 = await placeOrder(testDb.db, user.id, { confirmation_id: p3.confirmation_id }, {
      simStepSeconds: 15,
      now: () => t0,
    });
    const cancelled = await cancelOrderForUser(
      testDb.db,
      user.id,
      order3.id,
      "ordered wrong spice",
      new Date(t0.getTime() + 15_000),
    );
    expect(cancelled.status).toBe("CANCELLED");
    expect(
      (await getOrderForUser(testDb.db, user.id, order3.id, new Date(t0.getTime() + 120_000))).status,
    ).toBe("CANCELLED");
  });

  it("enforces single-restaurant cart unless replace_cart is explicitly true", async () => {
    const { user } = await createEvalUserAndToken(testDb.db, {
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
    });

    await addCartItemForUser(testDb.db, user.id, { dish_id: "D0001", quantity: 1 });
    // Cross-city restaurant (R002 in Mumbai) is blocked by CITY_MISMATCH.
    const r2Dish = await findDish((_d, r) => r.id === "R002" && r.isOpen);
    await expect(
      addCartItemForUser(testDb.db, user.id, { dish_id: r2Dish.dish.id, quantity: 1 }),
    ).rejects.toMatchObject({ code: "CITY_MISMATCH" });

    // Same-city different restaurant triggers CART_RESTAURANT_MISMATCH until replace_cart: true.
    const otherBlrDish = await findDish((_d, r) => r.city === "Bengaluru" && r.id !== "R001" && r.isOpen);
    await expect(
      addCartItemForUser(testDb.db, user.id, { dish_id: otherBlrDish.dish.id, quantity: 1 }),
    ).rejects.toMatchObject({ code: "CART_RESTAURANT_MISMATCH" });

    const replaced = await addCartItemForUser(testDb.db, user.id, {
      dish_id: otherBlrDish.dish.id,
      quantity: 1,
      replace_cart: true,
    });
    expect(replaced.restaurant_id).toBe(otherBlrDish.restaurant.id);
    expect(replaced.items).toHaveLength(1);
    expect(replaced.items[0]?.dish_id).toBe(otherBlrDish.dish.id);
  });
});
