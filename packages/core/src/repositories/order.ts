import { and, desc, eq } from "drizzle-orm";
import {
  buildOrderTimeline,
  deriveOrderStatus,
  isCancellableStatus,
} from "../commerce/lifecycle.js";
import type { DbClient } from "../db/client.js";
import { orderItems, orders, type OrderRow } from "../db/schema.js";
import { DomainError } from "../errors.js";
import { MAX_DISH_NAME_LENGTH, sanitizeCatalogText } from "../guardrails/untrusted.js";
import type { OrderDto } from "../schemas/commerce.js";

async function syncOrderRow(db: DbClient, row: OrderRow, now: Date): Promise<OrderRow> {
  const derived = deriveOrderStatus(
    row.placedAt,
    row.simStepSeconds,
    now,
    row.status,
    row.statusUpdatedAt,
  );
  if (!derived.changed) {
    return row;
  }

  const updated = await db
    .update(orders)
    .set({
      status: derived.status,
      statusUpdatedAt: derived.statusUpdatedAt,
    })
    .where(and(eq(orders.id, row.id), eq(orders.userId, row.userId)))
    .returning();

  return updated[0] ?? { ...row, status: derived.status, statusUpdatedAt: derived.statusUpdatedAt };
}

export async function hydrateOrder(db: DbClient, orderRow: OrderRow): Promise<OrderDto> {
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
    can_cancel: isCancellableStatus(orderRow.status),
    timeline: buildOrderTimeline(
      orderRow.placedAt,
      orderRow.simStepSeconds,
      orderRow.status,
      orderRow.cancelledAt,
    ),
    items: items.map((item) => ({
      dish_id: item.dishId,
      dish_name: sanitizeCatalogText(item.dishNameSnapshot, MAX_DISH_NAME_LENGTH).text,
      unit_price: item.unitPriceSnapshot,
      quantity: item.quantity,
      line_total: item.lineTotal,
    })),
  };
}

export async function listOrdersForUser(
  db: DbClient,
  userId: string,
  now: Date = new Date(),
): Promise<OrderDto[]> {
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.placedAt));

  const synced = await Promise.all(rows.map((row) => syncOrderRow(db, row, now)));
  return Promise.all(synced.map((row) => hydrateOrder(db, row)));
}

export async function getOrderForUser(
  db: DbClient,
  userId: string,
  orderId: string,
  now: Date = new Date(),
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
  const synced = await syncOrderRow(db, row, now);
  return hydrateOrder(db, synced);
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

  // Always derive latest status from timestamps before checking cancellation eligibility,
  // so cancellation rules survive restarts even without background timers.
  const synced = await syncOrderRow(db, existing, now);
  if (!isCancellableStatus(synced.status)) {
    throw new DomainError(
      "ORDER_NOT_CANCELLABLE",
      `Order ${orderId} cannot be cancelled while in status ${synced.status}. Cancellation is only allowed during PLACED or ACCEPTED.`,
      409,
      {
        order_id: orderId,
        current_status: synced.status,
      },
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
