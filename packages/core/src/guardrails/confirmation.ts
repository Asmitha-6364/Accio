import { createHash, randomBytes } from "node:crypto";

export const HIGH_VALUE_THRESHOLD_INR = 2000;
export const DEFAULT_CONFIRMATION_TTL_SECONDS = 300;

export interface SnapshotItem {
  readonly dishId: string;
  readonly quantity: number;
  readonly unitPrice: number;
}

export interface OrderSnapshot {
  readonly userId: string;
  readonly restaurantId: string;
  readonly deliveryAddress: string;
  readonly deliveryLat: number;
  readonly deliveryLng: number;
  readonly items: readonly SnapshotItem[];
  readonly subtotal: number;
  readonly deliveryFee: number;
  readonly taxAmount: number;
  readonly totalAmount: number;
}

export function generateConfirmationId(): string {
  return `cfm_${randomBytes(24).toString("base64url")}`;
}

export function canonicalizeOrderSnapshot(snapshot: OrderSnapshot): OrderSnapshot {
  const sortedItems = [...snapshot.items].sort((a, b) => a.dishId.localeCompare(b.dishId));
  return {
    userId: snapshot.userId,
    restaurantId: snapshot.restaurantId,
    deliveryAddress: snapshot.deliveryAddress,
    deliveryLat: Number(snapshot.deliveryLat.toFixed(6)),
    deliveryLng: Number(snapshot.deliveryLng.toFixed(6)),
    items: sortedItems.map((item) => ({
      dishId: item.dishId,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    })),
    subtotal: snapshot.subtotal,
    deliveryFee: snapshot.deliveryFee,
    taxAmount: snapshot.taxAmount,
    totalAmount: snapshot.totalAmount,
  };
}

export function computeSnapshotHash(snapshot: OrderSnapshot): string {
  const canonical = canonicalizeOrderSnapshot(snapshot);
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
}

export function requiresHighValueAck(totalAmountInr: number): boolean {
  return totalAmountInr > HIGH_VALUE_THRESHOLD_INR;
}
