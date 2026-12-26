import { and, desc, eq } from "drizzle-orm";
import type { DbClient } from "../db/client.js";
import { orderItems, orders, type OrderRow } from "../db/schema.js";
import { DomainError } from "../errors.js";
import type { OrderDto } from "../schemas/commerce.js";

async function hydrateOrder(db: DbClient, orderRow: OrderRow): Promise<OrderDto> {
  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderRow.id));

  return {
    id: orderRow.id,
    user_id: orderRow.userId,
    restaurant_id: orderRow.restaurantId,
    status: orderRow.status,
    delivery_address: orderRow.deliveryAddress,
    eta_minutes: orderRow.etaMinutes,
    subtotal: orderRow.subtotal,
    delivery_fee: orderRow.deliveryFee,
    tax_amount: orderRow.taxAmount,
    total_amount: orderRow.totalAmount,
    placed_at: orderRow.placedAt.toISOString(),
    status_updated_at: orderRow.statusUpdatedAt.toISOString(),
    cancelled_at: orderRow.cancelledAt ? orderRow.cancelledAt.toISOString() : null,
    cancel_reason: orderRow.cancelReason,
    items: items.map((item) => ({
      dish_id: item.dishId,
      dish_name: item.dishNameSnapshot,
      unit_price: item.unitPriceSnapshot,
      quantity: item.quantity,
      line_total: item.lineTotal,
    })),
  };
}

export async function listOrdersForUser(db: DbClient, userId: string): Promise<OrderDto[]> {
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.placedAt));

  return Promise.all(rows.map((row) => hydrateOrder(db, row)));
}

export async function getOrderForUser(
  db: DbClient,
  userId: string,
  orderId: string,
): Promise<OrderDto> {
  const rows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new DomainError("NOT_FOUND", `Order ${orderId} not found`, 404);
  }
  return hydrateOrder(db, row);
}

export async function cancelOrderForUser(
  db: DbClient,
  userId: string,
  orderId: string,
  reason?: string,
  now: Date = new Date(),
): Promise<OrderDto> {
  const rows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
    .limit(1);

  const existing = rows[0];
  if (!existing) {
    throw new DomainError("NOT_FOUND", `Order ${orderId} not found`, 404);
  }

  if (existing.status !== "PLACED" && existing.status !== "ACCEPTED") {
    throw new DomainError(
      "ORDER_NOT_CANCELLABLE",
      `Order cannot be cancelled while in status ${existing.status}`,
      409,
    );
  }

  const updated = await db
    .update(orders)
    .set({
      status: "CANCELLED",
      cancelledAt: now,
      statusUpdatedAt: now,
      cancelReason: reason ?? "Cancelled by user",
    })
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
    .returning();

  const row = updated[0];
  if (!row) {
    throw new DomainError("NOT_FOUND", `Order ${orderId} not found`, 404);
  }
  return hydrateOrder(db, row);
}
