import { and, eq } from "drizzle-orm";
import type { DbClient } from "../db/client.js";
import { cartItems, carts, dishes, restaurants, users } from "../db/schema.js";
import { DomainError } from "../errors.js";
import { MAX_DISH_NAME_LENGTH, sanitizeCatalogText } from "../guardrails/untrusted.js";
import { assertDishAndRestaurantAllowed } from "../guardrails/validate-dish.js";
import {
  type CartDto,
  type CartItemInput,
  CartItemInputSchema,
  type UpdateCartItemQuantity,
  UpdateCartItemQuantitySchema,
} from "../schemas/commerce.js";

async function ensureCartForUser(db: DbClient, userId: string) {
  const existing = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
  if (existing[0]) {
    return existing[0];
  }
  const inserted = await db
    .insert(carts)
    .values({ userId, restaurantId: null })
    .onConflictDoNothing()
    .returning();
  if (inserted[0]) {
    return inserted[0];
  }
  const refetched = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
  if (!refetched[0]) {
    throw new Error("Failed to create cart for user");
  }
  return refetched[0];
}

export async function getCartForUser(db: DbClient, userId: string): Promise<CartDto> {
  const cart = await ensureCartForUser(db, userId);
  const rows = await db
    .select({
      dishId: cartItems.dishId,
      quantity: cartItems.quantity,
      name: dishes.name,
      price: dishes.price,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id));

  const items = rows.map((row) => ({
    dish_id: row.dishId,
    name: sanitizeCatalogText(row.name, MAX_DISH_NAME_LENGTH).text,
    unit_price: row.price,
    quantity: row.quantity,
    line_total: row.price * row.quantity,
  }));

  const subtotal = items.reduce((sum, item) => sum + item.line_total, 0);

  return {
    id: cart.id,
    user_id: cart.userId,
    restaurant_id: cart.restaurantId,
    items,
    subtotal,
  };
}

export async function addCartItemForUser(
  db: DbClient,
  userId: string,
  rawInput: CartItemInput,
): Promise<CartDto> {
  const input = CartItemInputSchema.parse(rawInput);

  await db.transaction(async (tx) => {
    const userRows = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
    const user = userRows[0];
    if (!user) {
      throw new DomainError("NOT_FOUND", "User not found", 404);
    }

    const dishRows = await tx
      .select({ dish: dishes, restaurant: restaurants })
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(dishes.id, input.dish_id))
      .limit(1);

    const found = dishRows[0];
    if (!found) {
      throw new DomainError("NOT_FOUND", `Dish ${input.dish_id} not found`, 404);
    }

    // Hard guardrail enforcement at add_to_cart:
    // closed restaurant, diet compliance, allergen conflict/clarity, and same-city delivery.
    assertDishAndRestaurantAllowed(
      { diet: user.diet, allergens: user.allergens, city: user.city },
      {
        id: found.restaurant.id,
        name: found.restaurant.name,
        isOpen: found.restaurant.isOpen,
        city: found.restaurant.city,
      },
      {
        id: found.dish.id,
        name: found.dish.name,
        vegType: found.dish.vegType,
        jainFriendly: found.dish.jainFriendly,
        allergens: found.dish.allergens,
      },
    );

    const existingCartRows = await tx
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);

    let cart = existingCartRows[0];
    if (!cart) {
      const inserted = await tx
        .insert(carts)
        .values({ userId, restaurantId: found.restaurant.id })
        .returning();
      cart = inserted[0];
    }
    if (!cart) {
      throw new Error("Failed to resolve user cart");
    }

    if (cart.restaurantId !== null && cart.restaurantId !== found.restaurant.id) {
      if (!input.replace_cart) {
        throw new DomainError(
          "CART_RESTAURANT_MISMATCH",
          "Cart already contains items from another restaurant. Clear the cart or pass replace_cart: true.",
          409,
          {
            current_restaurant_id: cart.restaurantId,
            requested_restaurant_id: found.restaurant.id,
          },
        );
      }
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    }

    await tx
      .update(carts)
      .set({ restaurantId: found.restaurant.id, updatedAt: new Date() })
      .where(and(eq(carts.id, cart.id), eq(carts.userId, userId)));

    const existingItem = await tx
      .select()
      .from(cartItems)
      .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, input.dish_id)))
      .limit(1);

    const currentQty = existingItem[0]?.quantity ?? 0;
    const nextQty = currentQty + input.quantity;
    if (nextQty > 50) {
      throw new DomainError("INVALID_QUANTITY", "Quantity cannot exceed 50 per dish", 400);
    }

    if (existingItem[0]) {
      await tx
        .update(cartItems)
        .set({ quantity: nextQty, updatedAt: new Date() })
        .where(eq(cartItems.id, existingItem[0].id));
    } else {
      await tx.insert(cartItems).values({
        cartId: cart.id,
        dishId: input.dish_id,
        quantity: input.quantity,
      });
    }
  });

  return getCartForUser(db, userId);
}

export async function updateCartItemForUser(
  db: DbClient,
  userId: string,
  dishId: string,
  rawInput: UpdateCartItemQuantity,
): Promise<CartDto> {
  const input = UpdateCartItemQuantitySchema.parse(rawInput);
  const cart = await ensureCartForUser(db, userId);

  const userRows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const user = userRows[0];
  if (!user) {
    throw new DomainError("NOT_FOUND", "User not found", 404);
  }

  const dishRows = await db
    .select({ dish: dishes, restaurant: restaurants })
    .from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(eq(dishes.id, dishId))
    .limit(1);

  const found = dishRows[0];
  if (!found) {
    throw new DomainError("NOT_FOUND", `Dish ${dishId} is not in your cart`, 404);
  }

  const existing = await db
    .select({ id: cartItems.id })
    .from(cartItems)
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)))
    .limit(1);

  if (!existing[0]) {
    throw new DomainError("NOT_FOUND", `Dish ${dishId} is not in your cart`, 404);
  }

  assertDishAndRestaurantAllowed(
    { diet: user.diet, allergens: user.allergens, city: user.city },
    {
      id: found.restaurant.id,
      name: found.restaurant.name,
      isOpen: found.restaurant.isOpen,
      city: found.restaurant.city,
    },
    {
      id: found.dish.id,
      name: found.dish.name,
      vegType: found.dish.vegType,
      jainFriendly: found.dish.jainFriendly,
      allergens: found.dish.allergens,
    },
  );

  await db
    .update(cartItems)
    .set({ quantity: input.quantity, updatedAt: new Date() })
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)));

  return getCartForUser(db, userId);
}

export async function removeCartItemForUser(
  db: DbClient,
  userId: string,
  dishId: string,
): Promise<CartDto> {
  const cart = await ensureCartForUser(db, userId);
  const deleted = await db
    .delete(cartItems)
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)))
    .returning();

  if (!deleted[0]) {
    throw new DomainError("NOT_FOUND", `Dish ${dishId} is not in your cart`, 404);
  }

  const remaining = await db
    .select({ id: cartItems.id })
    .from(cartItems)
    .where(eq(cartItems.cartId, cart.id))
    .limit(1);

  if (remaining.length === 0) {
    await db
      .update(carts)
      .set({ restaurantId: null, updatedAt: new Date() })
      .where(and(eq(carts.id, cart.id), eq(carts.userId, userId)));
  }

  return getCartForUser(db, userId);
}

export async function clearCartForUser(db: DbClient, userId: string): Promise<CartDto> {
  const cart = await ensureCartForUser(db, userId);
  await db.transaction(async (tx) => {
    await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tx
      .update(carts)
      .set({ restaurantId: null, updatedAt: new Date() })
      .where(and(eq(carts.id, cart.id), eq(carts.userId, userId)));
  });
  return getCartForUser(db, userId);
}
