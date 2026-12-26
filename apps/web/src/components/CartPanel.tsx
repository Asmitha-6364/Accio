"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, Minus, Plus, ShoppingBag, Trash2 } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import type { CartDto, OrderDto, OrderPreviewDto } from "@/lib/types";

interface CartPanelProps {
  cart: CartDto | null;
  defaultBudget: number | null;
  onCartChanged: (cart: CartDto) => void;
  onOrderPlaced: (order: OrderDto) => void;
}

export function CartPanel({
  cart,
  defaultBudget,
  onCartChanged,
  onOrderPlaced,
}: CartPanelProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<OrderPreviewDto | null>(null);
  const [highValueAck, setHighValueAck] = useState(false);

  const items = cart?.items ?? [];
  const subtotal = cart?.subtotal ?? 0;

  async function updateQty(dishId: string, nextQty: number) {
    setError(null);
    setBusy(true);
    setPreview(null);
    setHighValueAck(false);
    try {
      const data =
        nextQty <= 0
          ? await apiFetch<{ cart: CartDto }>(`/api/cart/items/${dishId}`, {
              method: "DELETE",
            })
          : await apiFetch<{ cart: CartDto }>(`/api/cart/items/${dishId}`, {
              method: "PATCH",
              body: JSON.stringify({ quantity: nextQty }),
            });
      onCartChanged(data.cart);
    } catch (err) {
      setError(err instanceof ApiError ? `${err.code}: ${err.message}` : "Failed to update cart");
    } finally {
      setBusy(false);
    }
  }

  async function clearCart() {
    setError(null);
    setBusy(true);
    setPreview(null);
    setHighValueAck(false);
    try {
      const data = await apiFetch<{ cart: CartDto }>("/api/cart", { method: "DELETE" });
      onCartChanged(data.cart);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to clear cart");
    } finally {
      setBusy(false);
    }
  }

  async function handlePreview() {
    setError(null);
    setBusy(true);
    setHighValueAck(false);
    try {
      const data = await apiFetch<{ preview: OrderPreviewDto }>("/api/orders/preview", {
        method: "POST",
      });
      setPreview(data.preview);
    } catch (err) {
      setError(err instanceof ApiError ? `${err.code}: ${err.message}` : "Preview failed");
    } finally {
      setBusy(false);
    }
  }

  async function handlePlace() {
    if (!preview) return;
    setError(null);
    setBusy(true);
    try {
      const data = await apiFetch<{ order: OrderDto }>("/api/orders", {
        method: "POST",
        body: JSON.stringify({
          confirmation_id: preview.confirmation_id,
          ...(preview.requires_high_value_ack ? { confirm_high_value: highValueAck } : {}),
        }),
      });
      setPreview(null);
      setHighValueAck(false);
      onOrderPlaced(data.order);
      const refreshed = await apiFetch<{ cart: CartDto }>("/api/cart");
      onCartChanged(refreshed.cart);
    } catch (err) {
      setError(err instanceof ApiError ? `${err.code}: ${err.message}` : "Order failed");
    } finally {
      setBusy(false);
    }
  }

  const overBudget = defaultBudget !== null && subtotal > defaultBudget;
  const overHighValue = subtotal > 2000;

  return (
    <aside className="flex h-full flex-col border-l border-stone-200 bg-white">
      <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-stone-900">
          <ShoppingBag className="h-4 w-4 text-orange-600" />
          Live Cart
          {items.length > 0 && (
            <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-bold text-orange-700">
              {items.reduce((sum, i) => sum + i.quantity, 0)}
            </span>
          )}
        </h2>
        {items.length > 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={clearCart}
            className="text-xs font-medium text-stone-500 hover:text-red-600 disabled:opacity-50"
          >
            Clear
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">
            {error}
          </div>
        )}

        {items.length === 0 ? (
          <div className="py-12 text-center">
            <ShoppingBag className="mx-auto h-8 w-8 text-stone-300" />
            <p className="mt-2 text-sm font-medium text-stone-500">Your cart is empty</p>
            <p className="mt-1 text-xs text-stone-400">
              Ask Genie to search menus and add safe dishes for you.
            </p>
          </div>
        ) : (
          <>
            {cart?.restaurant_id && (
              <div className="rounded-md bg-stone-50 px-2.5 py-1.5 text-xs text-stone-600 border border-stone-200">
                Restaurant: <span className="font-mono font-semibold">{cart.restaurant_id}</span>
              </div>
            )}

            <ul className="divide-y divide-stone-100">
              {items.map((item) => (
                <li key={item.dish_id} className="py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium text-stone-900">{item.name}</p>
                      <p className="text-xs text-stone-500">
                        ₹{item.unit_price} each · <span className="font-mono">{item.dish_id}</span>
                      </p>
                    </div>
                    <span className="text-sm font-semibold text-stone-900">
                      ₹{item.line_total}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <div className="inline-flex items-center rounded-md border border-stone-200 bg-stone-50">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => updateQty(item.dish_id, item.quantity - 1)}
                        className="p-1 text-stone-600 hover:text-stone-900 disabled:opacity-40"
                        aria-label={`Decrease ${item.name}`}
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <span className="min-w-[1.75rem] text-center text-xs font-semibold">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        disabled={busy || item.quantity >= 50}
                        onClick={() => updateQty(item.dish_id, item.quantity + 1)}
                        className="p-1 text-stone-600 hover:text-stone-900 disabled:opacity-40"
                        aria-label={`Increase ${item.name}`}
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => updateQty(item.dish_id, 0)}
                      className="p-1 text-stone-400 hover:text-red-600"
                      aria-label={`Remove ${item.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            {overHighValue && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>Orders above ₹2,000 require explicit second confirmation.</span>
              </div>
            )}

            {!overHighValue && overBudget && (
              <div className="flex items-start gap-2 rounded-lg border border-orange-200 bg-orange-50 p-2.5 text-xs text-orange-800">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-orange-600" />
                <span>Above your default budget of ₹{defaultBudget}.</span>
              </div>
            )}

            {preview && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-xs space-y-2">
                <div className="flex items-center gap-1.5 font-semibold text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  Order Preview Ready
                </div>
                <div className="space-y-1 text-stone-700">
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span>₹{preview.subtotal}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Delivery fee ({preview.distance_km} km)</span>
                    <span>₹{preview.delivery_fee}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>GST (5%)</span>
                    <span>₹{preview.tax_amount}</span>
                  </div>
                  <div className="flex justify-between border-t border-emerald-200 pt-1 font-bold text-stone-900">
                    <span>Total · ETA {preview.eta_minutes}m</span>
                    <span>₹{preview.total_amount}</span>
                  </div>
                </div>
                <p className="text-[11px] text-stone-500">
                  Deliver to: {preview.delivery_address}
                </p>

                {preview.requires_high_value_ack && (
                  <label className="flex items-start gap-2 rounded border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={highValueAck}
                      onChange={(e) => setHighValueAck(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      I confirm placing this high-value order of ₹{preview.total_amount} (above ₹2,000).
                    </span>
                  </label>
                )}

                <button
                  type="button"
                  disabled={busy || (preview.requires_high_value_ack && !highValueAck)}
                  onClick={handlePlace}
                  className="w-full rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {busy ? "Placing..." : `Confirm & Place Order (₹${preview.total_amount})`}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {items.length > 0 && (
        <div className="border-t border-stone-200 p-4 space-y-2 bg-stone-50">
          <div className="flex justify-between text-sm">
            <span className="text-stone-600">Subtotal</span>
            <span className="font-bold text-stone-900">₹{subtotal}</span>
          </div>
          {!preview && (
            <button
              type="button"
              disabled={busy}
              onClick={handlePreview}
              className="w-full rounded-lg bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
            >
              {busy ? "Checking guardrails..." : "Preview Order"}
            </button>
          )}
        </div>
      )}
    </aside>
  );
}
