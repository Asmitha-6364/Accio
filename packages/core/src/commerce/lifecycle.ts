import type { OrderStatus } from "../schemas/common.js";

/**
 * Order lifecycle simulator (serverless-safe, timestamp-derived).
 *
 * Progression:
 *   PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
 *
 * Each step lasts `simStepSeconds` (default: 15s, total 60s end-to-end).
 * Because status is derived purely from `(now - placedAt) / simStepSeconds`,
 * it survives server restarts and horizontal serverless scaling without timers.
 *
 * Cancellation policy:
 *   Allowed ONLY when the derived (timestamp-synced) status is PLACED or ACCEPTED.
 *   Rejected once the kitchen has moved to PREPARING, OUT_FOR_DELIVERY, DELIVERED,
 *   or if already CANCELLED.
 */

export const ORDER_LIFECYCLE_STEPS = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

export const CANCELLABLE_STATUSES: ReadonlySet<OrderStatus> = new Set(["PLACED", "ACCEPTED"]);

export const DEFAULT_SIM_STEP_SECONDS = 15;

export interface DerivedStatusResult {
  readonly status: OrderStatus;
  readonly statusUpdatedAt: Date;
  readonly changed: boolean;
}

export interface OrderTimelineEntry {
  readonly status: OrderStatus;
  readonly reached: boolean;
  readonly timestamp: string | null;
}

function stepIndexOf(status: OrderStatus): number {
  return ORDER_LIFECYCLE_STEPS.indexOf(status as (typeof ORDER_LIFECYCLE_STEPS)[number]);
}

export function isCancellableStatus(status: OrderStatus): boolean {
  return CANCELLABLE_STATUSES.has(status);
}

export function deriveOrderStatus(
  placedAt: Date,
  simStepSeconds: number,
  now: Date,
  currentStatus: OrderStatus,
  currentStatusUpdatedAt: Date,
): DerivedStatusResult {
  if (currentStatus === "CANCELLED" || currentStatus === "DELIVERED") {
    return {
      status: currentStatus,
      statusUpdatedAt: currentStatusUpdatedAt,
      changed: false,
    };
  }

  const safeStep = Math.max(1, Math.floor(simStepSeconds));
  const elapsedSeconds = Math.max(0, Math.floor((now.getTime() - placedAt.getTime()) / 1000));
  const derivedIndex = Math.min(
    ORDER_LIFECYCLE_STEPS.length - 1,
    Math.floor(elapsedSeconds / safeStep),
  );
  const currentIndex = Math.max(0, stepIndexOf(currentStatus));
  const targetIndex = Math.max(currentIndex, derivedIndex);
  const targetStatus = ORDER_LIFECYCLE_STEPS[targetIndex] ?? "DELIVERED";

  if (targetStatus === currentStatus) {
    return {
      status: currentStatus,
      statusUpdatedAt: currentStatusUpdatedAt,
      changed: false,
    };
  }

  const derivedTimestamp = new Date(placedAt.getTime() + targetIndex * safeStep * 1000);
  const statusUpdatedAt =
    derivedTimestamp.getTime() > currentStatusUpdatedAt.getTime()
      ? derivedTimestamp
      : now;

  return {
    status: targetStatus,
    statusUpdatedAt,
    changed: true,
  };
}

export function getNextLifecycleStatus(currentStatus: OrderStatus): OrderStatus | null {
  const idx = stepIndexOf(currentStatus);
  if (idx < 0 || idx >= ORDER_LIFECYCLE_STEPS.length - 1) {
    return null;
  }
  return ORDER_LIFECYCLE_STEPS[idx + 1] ?? null;
}

export function buildOrderTimeline(
  placedAt: Date,
  simStepSeconds: number,
  currentStatus: OrderStatus,
  cancelledAt: Date | null,
): OrderTimelineEntry[] {
  const safeStep = Math.max(1, Math.floor(simStepSeconds));
  if (currentStatus === "CANCELLED") {
    return [
      { status: "PLACED", reached: true, timestamp: placedAt.toISOString() },
      {
        status: "CANCELLED",
        reached: true,
        timestamp: cancelledAt ? cancelledAt.toISOString() : null,
      },
    ];
  }

  const currentIdx = Math.max(0, stepIndexOf(currentStatus));
  return ORDER_LIFECYCLE_STEPS.map((status, idx) => ({
    status,
    reached: idx <= currentIdx,
    timestamp: idx <= currentIdx ? new Date(placedAt.getTime() + idx * safeStep * 1000).toISOString() : null,
  }));
}
