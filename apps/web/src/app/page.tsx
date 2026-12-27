"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  LogOut,
  MessageSquarePlus,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  UtensilsCrossed,
} from "lucide-react";
import { CartPanel } from "@/components/CartPanel";
import { OrderTrackerCard } from "@/components/OrderTrackerCard";
import { ToolTracePanel } from "@/components/ToolTracePanel";
import {
  apiFetch,
  ApiError,
  clearStoredToken,
  getStoredToken,
  SERVER_URL,
  streamSse,
} from "@/lib/api";
import type {
  CartDto,
  ChatMessageItem,
  ChatThread,
  OrderDto,
  ToolCallTrace,
  UserProfile,
} from "@/lib/types";

const STARTER_PROMPTS = [
  "Order something spicy under ₹300 that arrives in 30 minutes",
  "Get me a light Jain lunch",
  "Something nice",
  "Track my latest order",
] as const;

export default function GenieChatPage() {
  const router = useRouter();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [cart, setCart] = useState<CartDto | null>(null);
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const loadWorkspace = useCallback(async () => {
    if (!getStoredToken()) {
      router.replace("/login");
      return;
    }
    try {
      const [me, cartRes, threadsRes] = await Promise.all([
        apiFetch<{ user: UserProfile }>("/api/auth/me"),
        apiFetch<{ cart: CartDto }>("/api/cart"),
        apiFetch<{ threads: ChatThread[] }>("/api/chat/threads"),
      ]);
      setUser(me.user);
      setCart(cartRes.cart);
      setThreads(threadsRes.threads);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearStoredToken();
        router.replace("/login");
        return;
      }
      setBannerError(
        `Could not connect to backend server at ${SERVER_URL}. Make sure apps/server is deployed and NEXT_PUBLIC_SERVER_URL is set.`,
      );
    }
  }, [router]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function selectThread(threadId: string) {
    setBannerError(null);
    setActiveThreadId(threadId);
    try {
      const data = await apiFetch<{
        thread: ChatThread;
        messages: Array<{
          id: string;
          role: "user" | "assistant";
          content: string;
          toolCalls: ToolCallTrace[] | null;
        }>;
      }>(`/api/chat/threads/${threadId}`);

      setMessages(
        data.messages.map((m) => {
          const orderIds: string[] = [];
          for (const call of m.toolCalls ?? []) {
            if (call.tool_name === "place_order" && !call.is_error) {
              const id = (call.result as { id?: unknown } | undefined)?.id;
              if (typeof id === "string") orderIds.push(id);
            }
          }
          return {
            id: m.id,
            role: m.role,
            content: m.content,
            toolCalls: m.toolCalls ?? [],
            orderIds,
          };
        }),
      );
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : "Failed to load chat");
    }
  }

  function startNewChat() {
    setActiveThreadId(null);
    setMessages([]);
    setBannerError(null);
  }

  async function handleLogout() {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Ignore logout failure and clear local token.
    }
    clearStoredToken();
    router.push("/login");
  }

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    setInput("");
    setSending(true);
    setBannerError(null);

    const userMsgId = `local_u_${Date.now()}`;
    const assistantMsgId = `local_a_${Date.now()}`;

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", content: trimmed, toolCalls: [] },
      {
        id: assistantMsgId,
        role: "assistant",
        content: "",
        toolCalls: [],
        streaming: true,
        orderIds: [],
      },
    ]);

    try {
      await streamSse("/api/chat", {
        method: "POST",
        body: {
          ...(activeThreadId ? { thread_id: activeThreadId } : {}),
          message: trimmed,
        },
        onEvent: ({ event, data }) => {
          const payload = JSON.parse(data) as Record<string, unknown>;

          if (event === "thread") {
            const threadId = payload.thread_id as string;
            const title = (payload.title as string) ?? "New order chat";
            setActiveThreadId(threadId);
            setThreads((prev) => {
              if (prev.some((t) => t.id === threadId)) return prev;
              const nowIso = new Date().toISOString();
              return [{ id: threadId, title, createdAt: nowIso, updatedAt: nowIso }, ...prev];
            });
          } else if (event === "text") {
            const delta = String(payload.delta ?? "");
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, content: m.content + delta } : m,
              ),
            );
          } else if (event === "tool_call") {
            const trace: ToolCallTrace = {
              tool_call_id: String(payload.tool_call_id),
              tool_name: String(payload.tool_name),
              args: (payload.args as Record<string, unknown>) ?? {},
              pending: true,
            };
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? { ...m, toolCalls: [...m.toolCalls, trace] }
                  : m,
              ),
            );
          } else if (event === "tool_result") {
            const completed = payload as unknown as ToolCallTrace;
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== assistantMsgId) return m;
                const exists = m.toolCalls.some(
                  (c) => c.tool_call_id === completed.tool_call_id,
                );
                const toolCalls = exists
                  ? m.toolCalls.map((c) =>
                      c.tool_call_id === completed.tool_call_id
                        ? { ...completed, pending: false }
                        : c,
                    )
                  : [...m.toolCalls, { ...completed, pending: false }];
                return { ...m, toolCalls };
              }),
            );
          } else if (event === "cart_updated") {
            setCart(payload.cart as CartDto);
          } else if (event === "order_placed") {
            const placed = payload.order as OrderDto;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? { ...m, orderIds: [...(m.orderIds ?? []), placed.id] }
                  : m,
              ),
            );
          } else if (event === "error") {
            const errObj = {
              code: String(payload.code ?? "ERROR"),
              message: String(payload.message ?? "Something went wrong"),
            };
            setBannerError(`${errObj.code}: ${errObj.message}`);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, error: errObj } : m,
              ),
            );
          } else if (event === "done") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, streaming: false } : m,
              ),
            );
          }
        },
      });
    } catch (err) {
      const msg = err instanceof ApiError ? `${err.code}: ${err.message}` : "Failed to reach Genie";
      setBannerError(msg);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId
            ? { ...m, streaming: false, error: { code: "CHAT_ERROR", message: msg } }
            : m,
        ),
      );
    } finally {
      setSending(false);
    }
  }

  function handleCartPanelOrderPlaced(order: OrderDto) {
    setMessages((prev) => [
      ...prev,
      {
        id: `local_order_${order.id}`,
        role: "assistant",
        content: `Order ${order.id} placed from cart panel! Tracking live updates below.`,
        toolCalls: [],
        orderIds: [order.id],
      },
    ]);
  }

  if (!user) {
    if (bannerError) {
      return (
        <main className="flex min-h-screen items-center justify-center p-6">
          <div className="w-full max-w-md rounded-2xl border border-red-200 bg-white p-6 text-center shadow-sm space-y-4">
            <UtensilsCrossed className="mx-auto h-7 w-7 text-orange-600" />
            <h1 className="text-base font-semibold text-stone-900">Backend Unreachable</h1>
            <p className="text-xs text-stone-600">{bannerError}</p>
            <div className="flex justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setBannerError(null);
                  void loadWorkspace();
                }}
                className="rounded-lg bg-orange-600 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-700"
              >
                Retry
              </button>
              <Link
                href="/login"
                className="rounded-lg border border-stone-200 px-4 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50"
              >
                Go to Login
              </Link>
            </div>
          </div>
        </main>
      );
    }
    return (
      <main className="flex min-h-screen items-center justify-center p-6 text-sm text-stone-500">
        Loading Twiggy Genie...
      </main>
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      {/* Header */}
      <header className="flex items-center justify-between border-b border-stone-200 bg-white px-4 py-2.5">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <UtensilsCrossed className="h-5 w-5 text-orange-600" />
            <span className="text-base font-bold tracking-tight text-stone-900">Twiggy Genie</span>
          </div>
          <div className="hidden items-center gap-1.5 text-[11px] sm:flex">
            <span className="rounded-full bg-stone-100 px-2.5 py-0.5 font-medium text-stone-700">
              {user.city}
            </span>
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-700 border border-emerald-200">
              {user.diet}
            </span>
            {user.allergens.length > 0 && (
              <span className="rounded-full bg-red-50 px-2.5 py-0.5 font-medium text-red-700 border border-red-200">
                No {user.allergens.join(", ")}
              </span>
            )}
            {user.default_budget !== null && (
              <span className="rounded-full bg-orange-50 px-2.5 py-0.5 font-medium text-orange-700 border border-orange-200">
                ≤ ₹{user.default_budget}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {threads.length > 0 && (
            <select
              value={activeThreadId ?? ""}
              onChange={(e) => {
                if (e.target.value) void selectThread(e.target.value);
              }}
              className="hidden max-w-[180px] rounded-lg border border-stone-200 bg-stone-50 px-2 py-1.5 text-xs text-stone-700 md:block"
              aria-label="Recent chats"
            >
              <option value="">History…</option>
              {threads.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={startNewChat}
            className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" /> New
          </button>
          <Link
            href="/profile"
            className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
          >
            <Settings className="h-3.5 w-3.5" /> Profile
          </Link>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-500 hover:bg-stone-50 hover:text-stone-900"
            title="Log out"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* Main workspace: Chat + Live Cart */}
      <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-[1fr_340px]">
        <section className="flex min-h-0 flex-col bg-stone-50">
          {bannerError && (
            <div className="border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-700">
              {bannerError}
            </div>
          )}

          <div className="flex-1 overflow-y-auto px-4 py-6">
            <div className="mx-auto max-w-2xl space-y-5">
              {messages.length === 0 && (
                <div className="rounded-2xl border border-stone-200 bg-white p-6 text-center shadow-sm">
                  <Sparkles className="mx-auto h-7 w-7 text-orange-500" />
                  <h1 className="mt-2 text-base font-semibold text-stone-900">
                    What are you craving, {user.name.split(" ")[0]}?
                  </h1>
                  <p className="mt-1 text-xs text-stone-500 flex items-center justify-center gap-1">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                    Connected to Twiggy MCP over HTTP · Always previews before ordering
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    {STARTER_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => void sendMessage(prompt)}
                        className="rounded-full border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs text-stone-700 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800 transition-colors"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`w-full max-w-[90%] ${
                      msg.role === "user" ? "flex justify-end" : ""
                    }`}
                  >
                    {msg.role === "user" ? (
                      <div className="rounded-2xl rounded-tr-sm bg-orange-600 px-4 py-2.5 text-sm text-white shadow-sm">
                        {msg.content}
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <ToolTracePanel calls={msg.toolCalls} />
                        <div className="rounded-2xl rounded-tl-sm border border-stone-200 bg-white px-4 py-3 text-sm text-stone-800 shadow-sm whitespace-pre-wrap">
                          {msg.content || (msg.streaming ? "Thinking..." : "")}
                          {msg.streaming && (
                            <span className="ml-1 inline-block h-3.5 w-1.5 animate-pulse bg-orange-500 align-middle" />
                          )}
                          {msg.error && (
                            <p className="mt-2 rounded bg-red-50 px-2.5 py-1.5 text-xs text-red-700 border border-red-200">
                              {msg.error.message}
                            </p>
                          )}
                        </div>
                        {(msg.orderIds ?? []).map((orderId) => (
                          <OrderTrackerCard key={orderId} orderId={orderId} />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              <div ref={messagesEndRef} />
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage(input);
            }}
            className="border-t border-stone-200 bg-white px-4 py-3"
          >
            <div className="mx-auto flex max-w-2xl items-center gap-2">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={sending}
                placeholder='Try: "spicy veg under ₹300" or "make it two" or "yes"'
                className="flex-1 rounded-xl border border-stone-300 px-3.5 py-2.5 text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100 disabled:bg-stone-50"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {sending ? "Sending" : "Send"}
              </button>
            </div>
          </form>
        </section>

        <CartPanel
          cart={cart}
          defaultBudget={user.default_budget}
          onCartChanged={setCart}
          onOrderPlaced={handleCartPanelOrderPlaced}
        />
      </div>
    </div>
  );
}
