"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Clock, PackageCheck, XCircle } from "lucide-react";
import { apiFetch, ApiError, streamSse } from "@/lib/api";
import type { OrderDto, OrderStatus } from "@/lib/types";

const STEPS: readonly OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

const LABELS: Record<OrderStatus, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

export function OrderTrackerCard({ orderId }: { orderId: string }) {
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    let active = true;
    let controller: AbortController | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    async function connect() {
      controller = new AbortController();
      let terminal = false;

      try {
        await streamSse(`/api/orders/${orderId}/stream`, {
          signal: controller.signal,
          onEvent: ({ event, data }) => {
            if (!active) return;
            if (event === "status") {
              const parsed = JSON.parse(data) as OrderDto;
              setOrder(parsed);
              if (parsed.status === "DELIVERED" || parsed.status === "CANCELLED") {
                terminal = true;
              }
            } else if (event === "done") {
              const parsed = JSON.parse(data) as { status?: string };
              if (parsed.status === "DELIVERED" || parsed.status === "CANCELLED") {
                terminal = true;
              }
            }
          },
        });
      } catch (err) {
        if (!active || controller.signal.aborted) return;
        setError(err instanceof ApiError ? err.message : "Live stream reconnecting...");
      }

      if (active && !terminal && !controller.signal.aborted) {
        retryTimer = setTimeout(() => void connect(), 2000);
      }
    }

    void connect();

    return () => {
      active = false;
      controller?.abort();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [orderId]);

  async function handleCancel() {
    if (!order) return;
    setCancelling(true);
    setError(null);
    try {
      const data = await apiFetch<{ order: OrderDto }>(`/api/orders/${order.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: "Cancelled from live tracker" }),
      });
      setOrder(data.order);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not cancel order");
    } finally {
      setCancelling(false);
    }
  }

  if (!order) {
    return (
      <div className="mt-2 rounded-xl border border-orange-200 bg-orange-50/50 p-3 text-xs text-stone-600">
        Connecting to live status stream for <span className="font-mono font-semibold">{orderId}</span>...
      </div>
    );
  }

  const currentStep = STEPS.indexOf(order.status);
  const isCancelled = order.status === "CANCELLED";
  const isDelivered = order.status === "DELIVERED";

  return (
    <div className="mt-2 rounded-xl border border-stone-200 bg-white p-4 shadow-sm space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-sm font-semibold text-stone-900">
            {isCancelled ? (
              <XCircle className="h-4 w-4 text-red-600" />
            ) : isDelivered ? (
              <PackageCheck className="h-4 w-4 text-emerald-600" />
            ) : (
              <Clock className="h-4 w-4 text-orange-600" />
            )}
            <span>Order {order.id}</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                isCancelled
                  ? "bg-red-100 text-red-700"
                  : isDelivered
                    ? "bg-emerald-100 text-emerald-700"
                    : "bg-orange-100 text-orange-700"
              }`}
            >
              {LABELS[order.status]}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-stone-500">
            ₹{order.total_amount} · ETA {order.eta_minutes}m · {order.delivery_address}
          </p>
        </div>

        {order.can_cancel && (
          <button
            type="button"
            disabled={cancelling}
            onClick={handleCancel}
            className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
          >
            {cancelling ? "Cancelling..." : "Cancel"}
          </button>
        )}
      </div>

      {!isCancelled && (
        <div className="grid grid-cols-5 gap-1">
          {STEPS.map((step, idx) => {
            const reached = idx <= currentStep;
            return (
              <div key={step} className="space-y-1">
                <div
                  className={`h-1.5 rounded-full transition-colors ${
                    reached ? (isDelivered ? "bg-emerald-500" : "bg-orange-500") : "bg-stone-200"
                  }`}
                />
                <p
                  className={`text-[10px] leading-tight ${
                    reached ? "font-semibold text-stone-800" : "text-stone-400"
                  }`}
                >
                  {LABELS[step]}
                </p>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-between text-[11px] text-stone-500">
        <span>
          {order.items.map((i) => `${i.quantity}× ${i.dish_name}`).join(", ")}
        </span>
        {!isCancelled && !isDelivered && (
          <span className="flex items-center gap-1 text-emerald-600 font-medium">
            <CheckCircle2 className="h-3 w-3" /> Live SSE
          </span>
        )}
      </div>

      {error && <p className="text-[11px] text-amber-700">{error}</p>}
    </div>
  );
}
