import { randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { hashToken } from "../auth/tokens.js";
import type { DbClient } from "../db/client.js";
import {
  cartItems,
  carts,
  dishes,
  orderConfirmations,
  orderItems,
  orders,
  restaurants,
  users,
  type DishRow,
  type RestaurantRow,
  type UserRow,
} from "../db/schema.js";
import { DomainError } from "../errors.js";
import {
  computeSnapshotHash,
  DEFAULT_CONFIRMATION_TTL_SECONDS,
  generateConfirmationId,
  HIGH_VALUE_THRESHOLD_INR,
  requiresHighValueAck,
  type OrderSnapshot,
} from "../guardrails/confirmation.js";
import {
  MAX_CUISINE_LENGTH,
  MAX_DISH_NAME_LENGTH,
  MAX_RESTAURANT_DESCRIPTION_LENGTH,
  MAX_RESTAURANT_NAME_LENGTH,
  sanitizeCatalogText,
} from "../guardrails/untrusted.js";
import {
  assertDishAndRestaurantAllowed,
  assertRestaurantOpen,
  evaluateDishGuardrails,
} from "../guardrails/validate-dish.js";
import { normalizeCityName } from "../schemas/common.js";
import {
  GetMenuInputSchema,
  PlaceOrderInputSchema,
  SearchRestaurantsInputSchema,
  type DishSummary,
  type GetMenuInput,
  type MenuResult,
  type OrderDto,
  type OrderPreviewDto,
  type OrderWarning,
  type PlaceOrderInput,
  type RestaurantSearchResult,
  type SearchRestaurantsInput,
} from "../schemas/commerce.js";
import { hydrateOrder } from "../repositories/order.js";
import {
  calculateEtaMinutes,
  calculateOrderPricing,
  estimateTravel,
} from "./eta.js";
import { DEFAULT_SIM_STEP_SECONDS } from "./lifecycle.js";

export interface CommerceOptions {
  readonly confirmationTtlSeconds?: number;
  readonly simStepSeconds?: number;
  readonly now?: () => Date;
}

function buildDishSummary(
  user: Pick<UserRow, "diet" | "allergens">,
  dish: DishRow,
  travelMinutes: number,
): DishSummary {
  const check = evaluateDishGuardrails(
    { diet: user.diet, allergens: user.allergens },
    {
      id: dish.id,
      name: dish.name,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      allergens: dish.allergens,
    },
  );

  const cleanDishName = sanitizeCatalogText(dish.name, MAX_DISH_NAME_LENGTH);

  return {
    id: dish.id,
    restaurant_id: dish.restaurantId,
    name: cleanDishName.text,
    veg_type: dish.vegType,
    jain_friendly: dish.jainFriendly,
    spice_level: dish.spiceLevel,
    allergens: Array.isArray(dish.allergens) ? [...dish.allergens] : [],
    price: dish.price,
    prep_minutes: dish.prepMinutes,
    eta_minutes: calculateEtaMinutes(dish.prepMinutes, travelMinutes),
    rating: Number(dish.rating),
    is_safe_for_user: check.allowed,
    blocked_reasons: check.errors.map((err) => ({
      code: err.code,
      message: err.message,
    })),
  };
}

function matchesDishFilters(
  dish: DishSummary,
  filters: {
    readonly query?: string | undefined;
    readonly veg_only?: boolean | undefined;
    readonly jain_only?: boolean | undefined;
    readonly max_price?: number | undefined;
    readonly max_spice?: number | undefined;
    readonly min_rating?: number | undefined;
    readonly max_eta_minutes?: number | undefined;
    readonly safe_for_user: boolean;
  },
  restaurantMatchesQuery: boolean,
): boolean {
  if (filters.safe_for_user && !dish.is_safe_for_user) return false;
  if (filters.veg_only && dish.veg_type !== "veg") return false;
  if (filters.jain_only && !(dish.veg_type === "veg" && dish.jain_friendly)) return false;
  if (filters.max_price !== undefined && dish.price > filters.max_price) return false;
  if (filters.max_spice !== undefined && dish.spice_level > filters.max_spice) return false;
  if (filters.min_rating !== undefined && dish.rating < filters.min_rating) return false;
  if (filters.max_eta_minutes !== undefined && dish.eta_minutes > filters.max_eta_minutes) {
    return false;
  }
  if (filters.query && !restaurantMatchesQuery) {
    const needle = filters.query.toLowerCase();
    if (!dish.name.toLowerCase().includes(needle)) return false;
  }
  return true;
}

export async function searchRestaurants(
  db: DbClient,
  userId: string,
  rawInput: SearchRestaurantsInput = {},
): Promise<RestaurantSearchResult[]> {
  const input = SearchRestaurantsInputSchema.parse(rawInput);

  const userRows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const user = userRows[0];
  if (!user) {
    throw new DomainError("NOT_FOUND", "User not found", 404);
  }

  const targetCity = normalizeCityName(input.city ?? user.city).toLowerCase();
  const cuisineNeedle = input.cuisine?.toLowerCase();
  const queryNeedle = input.query?.toLowerCase();

  const allRestaurants = await db.select().from(restaurants);
  const candidateRestaurants = allRestaurants.filter((r) => {
    if (r.city.toLowerCase() !== targetCity) return false;
    if (!input.include_closed && !r.isOpen) return false;
    if (cuisineNeedle && !r.cuisine.toLowerCase().includes(cuisineNeedle)) return false;
    if (input.min_rating !== undefined && Number(r.rating) < input.min_rating) return false;
    return true;
  });

  if (candidateRestaurants.length === 0) {
    return [];
  }

  const allDishes = await db.select().from(dishes);
  const dishesByRestaurant = new Map<string, DishRow[]>();
  for (const d of allDishes) {
    const list = dishesByRestaurant.get(d.restaurantId) ?? [];
    list.push(d);
    dishesByRestaurant.set(d.restaurantId, list);
  }

  const results: RestaurantSearchResult[] = [];

  for (const r of candidateRestaurants) {
    const travel = estimateTravel(
      { lat: user.lat, lng: user.lng },
      { lat: r.lat, lng: r.lng },
    );

    const restaurantMatchesQuery = queryNeedle
      ? r.name.toLowerCase().includes(queryNeedle) ||
        r.cuisine.toLowerCase().includes(queryNeedle)
      : false;

    const restDishes = dishesByRestaurant.get(r.id) ?? [];
    const summaries = restDishes
      .map((d) => buildDishSummary(user, d, travel.travelMinutes))
      .filter((d) =>
        matchesDishFilters(
          d,
          {
            query: input.query,
            veg_only: input.veg_only,
            jain_only: input.jain_only,
            max_price: input.max_price,
            max_spice: input.max_spice,
            max_eta_minutes: input.max_eta_minutes,
            safe_for_user: input.safe_for_user,
          },
          restaurantMatchesQuery,
        ),
      );

    if (summaries.length === 0) {
      continue;
    }

    summaries.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes || a.price - b.price);
    const minEta = summaries.reduce((min, d) => Math.min(min, d.eta_minutes), Number.POSITIVE_INFINITY);

    const cleanName = sanitizeCatalogText(r.name, MAX_RESTAURANT_NAME_LENGTH);
    const cleanCuisine = sanitizeCatalogText(r.cuisine, MAX_CUISINE_LENGTH);
    const cleanDescription = sanitizeCatalogText(r.description, MAX_RESTAURANT_DESCRIPTION_LENGTH);

    results.push({
      id: r.id,
      name: cleanName.text,
      city: r.city,
      cuisine: cleanCuisine.text,
      description: cleanDescription.text,
      untrusted_data: true,
      text_sanitized: cleanName.redacted || cleanCuisine.redacted || cleanDescription.redacted,
      rating: Number(r.rating),
      open_hours: r.openHours,
      is_open: r.isOpen,
      price_band: r.priceBand,
      distance_km: travel.distanceKm,
      travel_minutes: travel.travelMinutes,
      eta_minutes: minEta,
      matching_dish_count: summaries.length,
      sample_dishes: summaries.slice(0, 2),
    });
  }

  results.sort(
    (a, b) =>
      Number(b.is_open) - Number(a.is_open) ||
      b.rating - a.rating ||
      a.eta_minutes - b.eta_minutes,
  );

  return results.slice(0, input.limit);
}

export async function getMenu(
  db: DbClient,
  userId: string,
  rawInput: GetMenuInput,
): Promise<MenuResult> {
  const input = GetMenuInputSchema.parse(rawInput);

  const userRows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const user = userRows[0];
  if (!user) {
    throw new DomainError("NOT_FOUND", "User not found", 404);
  }

  const restRows = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, input.restaurant_id))
    .limit(1);
  const r = restRows[0];
  if (!r) {
    throw new DomainError("NOT_FOUND", `Restaurant ${input.restaurant_id} not found`, 404);
  }

  const travel = estimateTravel(
    { lat: user.lat, lng: user.lng },
    { lat: r.lat, lng: r.lng },
  );

  const restDishes = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, r.id));

  const filteredDishes = restDishes
    .map((d) => buildDishSummary(user, d, travel.travelMinutes))
    .filter((d) =>
      matchesDishFilters(
        d,
        {
          query: input.query,
          veg_only: input.veg_only,
          jain_only: input.jain_only,
          max_price: input.max_price,
          max_spice: input.max_spice,
          min_rating: input.min_rating,
          safe_for_user: input.safe_for_user,
        },
        false,
      ),
    )
    .sort((a, b) => b.rating - a.rating || a.price - b.price);

  const cleanName = sanitizeCatalogText(r.name, MAX_RESTAURANT_NAME_LENGTH);
  const cleanCuisine = sanitizeCatalogText(r.cuisine, MAX_CUISINE_LENGTH);
  const cleanDescription = sanitizeCatalogText(r.description, MAX_RESTAURANT_DESCRIPTION_LENGTH);

  return {
    restaurant: {
      id: r.id,
      name: cleanName.text,
      city: r.city,
      cuisine: cleanCuisine.text,
      description: cleanDescription.text,
      untrusted_data: true,
      text_sanitized: cleanName.redacted || cleanCuisine.redacted || cleanDescription.redacted,
      rating: Number(r.rating),
      open_hours: r.openHours,
      is_open: r.isOpen,
      price_band: r.priceBand,
      distance_km: travel.distanceKm,
      travel_minutes: travel.travelMinutes,
    },
    dishes: filteredDishes,
  };
}

interface LoadedCartContext {
  readonly user: UserRow;
  readonly cartId: string;
  readonly restaurant: RestaurantRow;
  readonly rows: readonly {
    readonly dish: DishRow;
    readonly quantity: number;
  }[];
  readonly snapshot: OrderSnapshot;
  readonly snapshotHash: string;
  readonly distanceKm: number;
  readonly travelMinutes: number;
  readonly etaMinutes: number;
  readonly requiresHighValueAck: boolean;
  readonly warnings: readonly OrderWarning[];
}

async function loadAndValidateCartForCheckout(
  db: DbClient,
  userId: string,
): Promise<LoadedCartContext> {
  const userRows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const user = userRows[0];
  if (!user) {
    throw new DomainError("NOT_FOUND", "User not found", 404);
  }

  const cartRows = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
  const cart = cartRows[0];
  if (!cart || !cart.restaurantId) {
    throw new DomainError("CART_EMPTY", "Your cart is empty", 422);
  }

  const restRows = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurantId))
    .limit(1);
  const restaurant = restRows[0];
  if (!restaurant) {
    throw new DomainError("NOT_FOUND", `Restaurant ${cart.restaurantId} not found`, 404);
  }

  const itemRows = await db
    .select({ dish: dishes, quantity: cartItems.quantity })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id));

  if (itemRows.length === 0) {
    throw new DomainError("CART_EMPTY", "Your cart is empty", 422);
  }

  // Re-enforce ALL guardrails against the CURRENT user profile, restaurant status, city, and dish metadata.
  assertRestaurantOpen({
    id: restaurant.id,
    name: restaurant.name,
    isOpen: restaurant.isOpen,
    city: restaurant.city,
  });
  for (const row of itemRows) {
    assertDishAndRestaurantAllowed(
      { diet: user.diet, allergens: user.allergens, city: user.city },
      {
        id: restaurant.id,
        name: restaurant.name,
        isOpen: restaurant.isOpen,
        city: restaurant.city,
      },
      {
        id: row.dish.id,
        name: row.dish.name,
        vegType: row.dish.vegType,
        jainFriendly: row.dish.jainFriendly,
        allergens: row.dish.allergens,
      },
    );
  }

  const travel = estimateTravel(
    { lat: user.lat, lng: user.lng },
    { lat: restaurant.lat, lng: restaurant.lng },
  );
  const maxPrepMinutes = itemRows.reduce((max, r) => Math.max(max, r.dish.prepMinutes), 0);
  const etaMinutes = calculateEtaMinutes(maxPrepMinutes, travel.travelMinutes);

  const rawSubtotal = itemRows.reduce((sum, r) => sum + r.dish.price * r.quantity, 0);
  const pricing = calculateOrderPricing(rawSubtotal, travel.roadDistanceKm);

  const snapshot: OrderSnapshot = {
    userId: user.id,
    diet: user.diet,
    allergens: user.allergens,
    defaultBudget: user.defaultBudget,
    restaurantId: restaurant.id,
    deliveryAddress: user.address,
    deliveryLat: user.lat,
    deliveryLng: user.lng,
    items: itemRows.map((r) => ({
      dishId: r.dish.id,
      quantity: r.quantity,
      unitPrice: r.dish.price,
    })),
    subtotal: pricing.subtotal,
    deliveryFee: pricing.deliveryFee,
    taxAmount: pricing.taxAmount,
    totalAmount: pricing.totalAmount,
  };

  const snapshotHash = computeSnapshotHash(snapshot);
  const highValue = requiresHighValueAck(pricing.totalAmount);

  const warnings: OrderWarning[] = [];
  if (highValue) {
    warnings.push({
      code: "HIGH_VALUE_ORDER",
      message: `Order total ₹${pricing.totalAmount} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Explicit high-value acknowledgement (confirm_high_value: true) is required to place this order.`,
    });
  }
  if (user.defaultBudget !== null && pricing.totalAmount > user.defaultBudget) {
    warnings.push({
      code: "OVER_DEFAULT_BUDGET",
      message: `Order total ₹${pricing.totalAmount} exceeds your default budget of ₹${user.defaultBudget}.`,
    });
  }

  return {
    user,
    cartId: cart.id,
    restaurant,
    rows: itemRows,
    snapshot,
    snapshotHash,
    distanceKm: travel.distanceKm,
    travelMinutes: travel.travelMinutes,
    etaMinutes,
    requiresHighValueAck: highValue,
    warnings,
  };
}

export async function previewOrder(
  db: DbClient,
  userId: string,
  options: CommerceOptions = {},
): Promise<OrderPreviewDto> {
  const now = (options.now ?? (() => new Date()))();
  const ttlSeconds = options.confirmationTtlSeconds ?? DEFAULT_CONFIRMATION_TTL_SECONDS;

  const ctx = await loadAndValidateCartForCheckout(db, userId);

  const confirmationId = generateConfirmationId();
  const tokenHash = hashToken(confirmationId);
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

  await db.insert(orderConfirmations).values({
    tokenHash,
    userId: ctx.user.id,
    cartId: ctx.cartId,
    restaurantId: ctx.restaurant.id,
    cartSnapshot: ctx.snapshot,
    snapshotHash: ctx.snapshotHash,
    deliveryAddress: ctx.snapshot.deliveryAddress,
    deliveryLat: ctx.snapshot.deliveryLat,
    deliveryLng: ctx.snapshot.deliveryLng,
    subtotal: ctx.snapshot.subtotal,
    deliveryFee: ctx.snapshot.deliveryFee,
    taxAmount: ctx.snapshot.taxAmount,
    totalAmount: ctx.snapshot.totalAmount,
    requiresHighValueAck: ctx.requiresHighValueAck,
    expiresAt,
    createdAt: now,
  });

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    restaurant_id: ctx.restaurant.id,
    restaurant_name: sanitizeCatalogText(ctx.restaurant.name, MAX_RESTAURANT_NAME_LENGTH).text,
    delivery_address: ctx.snapshot.deliveryAddress,
    eta_minutes: ctx.etaMinutes,
    distance_km: ctx.distanceKm,
    travel_minutes: ctx.travelMinutes,
    items: ctx.rows.map((r) => ({
      dish_id: r.dish.id,
      name: sanitizeCatalogText(r.dish.name, MAX_DISH_NAME_LENGTH).text,
      unit_price: r.dish.price,
      quantity: r.quantity,
      line_total: r.dish.price * r.quantity,
    })),
    subtotal: ctx.snapshot.subtotal,
    delivery_fee: ctx.snapshot.deliveryFee,
    tax_amount: ctx.snapshot.taxAmount,
    total_amount: ctx.snapshot.totalAmount,
    requires_high_value_ack: ctx.requiresHighValueAck,
    warnings: [...ctx.warnings],
  };
}

export async function placeOrder(
  db: DbClient,
  userId: string,
  rawInput: PlaceOrderInput,
  options: CommerceOptions = {},
): Promise<OrderDto> {
  const input = PlaceOrderInputSchema.parse(rawInput);
  if (!input.confirmation_id) {
    throw new DomainError(
      "CONFIRMATION_REQUIRED",
      "A valid confirmation_id from preview_order is required before placing an order",
      400,
    );
  }

  const now = (options.now ?? (() => new Date()))();
  const simStepSeconds = options.simStepSeconds ?? DEFAULT_SIM_STEP_SECONDS;
  const tokenHash = hashToken(input.confirmation_id);

  const createdOrder = await db.transaction(async (tx) => {
    const cfmRows = await tx
      .select()
      .from(orderConfirmations)
      .where(and(eq(orderConfirmations.tokenHash, tokenHash), eq(orderConfirmations.userId, userId)))
      .limit(1);

    const confirmation = cfmRows[0];
    if (!confirmation) {
      throw new DomainError(
        "CONFIRMATION_INVALID",
        "Confirmation ID is invalid or does not belong to this user",
        403,
      );
    }

    if (confirmation.usedAt !== null) {
      throw new DomainError(
        "CONFIRMATION_ALREADY_USED",
        "Confirmation ID has already been used. Call preview_order to start a new checkout.",
        409,
      );
    }

    if (confirmation.expiresAt.getTime() <= now.getTime()) {
      throw new DomainError(
        "CONFIRMATION_EXPIRED",
        "Confirmation ID has expired. Call preview_order for a fresh confirmation.",
        410,
      );
    }

    // Re-enforce ALL guardrails (closed restaurant, diet, allergen clarity & conflict)
    // against current database state at place_order time!
    const ctx = await loadAndValidateCartForCheckout(tx as unknown as DbClient, userId);

    if (ctx.snapshotHash !== confirmation.snapshotHash) {
      throw new DomainError(
        "CART_CHANGED_REPREVIEW_REQUIRED",
        "Your cart, dish pricing, or delivery address changed after preview_order. Please call preview_order again.",
        409,
      );
    }

    if (ctx.requiresHighValueAck && input.confirm_high_value !== true) {
      throw new DomainError(
        "HIGH_VALUE_RECONFIRM_REQUIRED",
        `Order total ₹${ctx.snapshot.totalAmount} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Please confirm explicitly with confirm_high_value: true.`,
        422,
        {
          total_amount: ctx.snapshot.totalAmount,
          threshold: HIGH_VALUE_THRESHOLD_INR,
        },
      );
    }

    // Atomic single-use consumption prevents concurrent double-order races.
    const consumed = await tx
      .update(orderConfirmations)
      .set({ usedAt: now })
      .where(
        and(
          eq(orderConfirmations.id, confirmation.id),
          eq(orderConfirmations.userId, userId),
          isNull(orderConfirmations.usedAt),
        ),
      )
      .returning();

    if (!consumed[0]) {
      throw new DomainError(
        "CONFIRMATION_ALREADY_USED",
        "Confirmation ID was already consumed by another request",
        409,
      );
    }

    const orderId = `ORD-${randomBytes(5).toString("hex").toUpperCase()}`;
    const insertedOrders = await tx
      .insert(orders)
      .values({
        id: orderId,
        userId,
        restaurantId: ctx.restaurant.id,
        confirmationId: confirmation.id,
        status: "PLACED",
        deliveryAddress: ctx.snapshot.deliveryAddress,
        deliveryLat: ctx.snapshot.deliveryLat,
        deliveryLng: ctx.snapshot.deliveryLng,
        etaMinutes: ctx.etaMinutes,
        subtotal: ctx.snapshot.subtotal,
        deliveryFee: ctx.snapshot.deliveryFee,
        taxAmount: ctx.snapshot.taxAmount,
        totalAmount: ctx.snapshot.totalAmount,
        placedAt: now,
        statusUpdatedAt: now,
        simStepSeconds,
      })
      .returning();

    const orderRow = insertedOrders[0];
    if (!orderRow) {
      throw new Error("Failed to insert order");
    }

    await tx.insert(orderItems).values(
      ctx.rows.map((r) => ({
        orderId: orderRow.id,
        dishId: r.dish.id,
        dishNameSnapshot: r.dish.name,
        unitPriceSnapshot: r.dish.price,
        quantity: r.quantity,
        lineTotal: r.dish.price * r.quantity,
      })),
    );

    await tx.delete(cartItems).where(eq(cartItems.cartId, ctx.cartId));
    await tx
      .update(carts)
      .set({ restaurantId: null, updatedAt: now })
      .where(and(eq(carts.id, ctx.cartId), eq(carts.userId, userId)));

    return orderRow;
  });

  return hydrateOrder(db, createdOrder);
}
