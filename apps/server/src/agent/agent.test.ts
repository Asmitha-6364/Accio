import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { schema, seedCatalog, type DbClient } from "@twiggy/core";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import {
  evaluatePlaceOrderGate,
  isClearConfirmation,
  type ThreadMessageForGate,
} from "./confirmation-gate.js";
import { createMcpHttpToolBridge } from "./mcp-tools.js";
import { classifyLlmError, createLanguageModel } from "./provider.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_FOLDER = path.resolve(__dirname, "../../../../packages/core/drizzle");
const DATASET_DIR = path.resolve(
  __dirname,
  "../../../../data/1797832421911-twiggy_genie_v1/twiggy_genie_v1",
);

describe("confirmation gate rules", () => {
  it("accepts clear confirmations and rejects edits, questions, and negations", () => {
    for (const ok of [
      "yes",
      "Yes!",
      "yes please",
      "yep",
      "yeah",
      "sure",
      "ok",
      "okay",
      "confirm",
      "go ahead",
      "place the order",
      "looks good",
      "yes, go ahead",
    ]) {
      expect(isClearConfirmation(ok), ok).toBe(true);
    }

    for (const bad of [
      "",
      "no",
      "wait",
      "cancel",
      "maybe",
      "yes?",
      "how much is it?",
      "yes, but remove paneer",
      "yes make it two",
      "actually swap it",
      "not yet",
      "order something else",
    ]) {
      expect(isClearConfirmation(bad), bad).toBe(false);
    }
  });

  it("blocks place_order without prior preview, same-turn preview, or non-confirmation", () => {
    expect(evaluatePlaceOrderGate([], "yes", false).allowed).toBe(false);

    const previewMsg: ThreadMessageForGate = {
      role: "assistant",
      content: "Here is your preview: ₹385 total.",
      toolCalls: [
        {
          tool_call_id: "tc1",
          tool_name: "preview_order",
          args: {},
          is_error: false,
          result: {
            confirmation_id: "cfm_abc",
            total_amount: 385,
            requires_high_value_ack: false,
          },
        },
      ],
    };

    // Blocked when preview happened in the same turn.
    const sameTurn = evaluatePlaceOrderGate([previewMsg], "yes", true);
    expect(sameTurn.allowed).toBe(false);
    if (!sameTurn.allowed) expect(sameTurn.code).toBe("USER_CONFIRMATION_REQUIRED");

    // Blocked when latest user message isn't a clear confirmation.
    const nonConfirm = evaluatePlaceOrderGate([previewMsg], "yes but make it spicy", false);
    expect(nonConfirm.allowed).toBe(false);
    if (!nonConfirm.allowed) expect(nonConfirm.code).toBe("USER_CONFIRMATION_REQUIRED");

    // Allowed on clear "yes" after preview for <= ₹2,000.
    const allowed = evaluatePlaceOrderGate([previewMsg], "yes", false);
    expect(allowed.allowed).toBe(true);
    if (allowed.allowed) expect(allowed.confirmedHighValue).toBe(false);

    // Blocked if a later assistant turn mutated the cart after preview.
    const staleCartHistory: ThreadMessageForGate[] = [
      previewMsg,
      { role: "user", content: "make it two", toolCalls: null },
      {
        role: "assistant",
        content: "Updated quantity.",
        toolCalls: [
          {
            tool_call_id: "tc2",
            tool_name: "update_cart_item",
            args: { dish_id: "D0001", quantity: 2 },
            is_error: false,
            result: {},
          },
        ],
      },
    ];
    const stale = evaluatePlaceOrderGate(staleCartHistory, "yes", false);
    expect(stale.allowed).toBe(false);
    if (!stale.allowed) expect(stale.code).toBe("PREVIEW_REQUIRED_BEFORE_PLACE");
  });

  it("requires TWO separate explicit confirmations for orders above ₹2,000", () => {
    const highValuePreview: ThreadMessageForGate = {
      role: "assistant",
      content: "Total is ₹3,627 (above ₹2,000). Confirm?",
      toolCalls: [
        {
          tool_call_id: "tc1",
          tool_name: "preview_order",
          args: {},
          is_error: false,
          result: {
            confirmation_id: "cfm_hv",
            total_amount: 3627,
            requires_high_value_ack: true,
          },
        },
      ],
    };

    // 1st "yes" after preview -> blocked (asks for 2nd confirmation).
    const first = evaluatePlaceOrderGate([highValuePreview], "yes", false);
    expect(first.allowed).toBe(false);
    if (!first.allowed) {
      expect(first.code).toBe("HIGH_VALUE_SECOND_CONFIRMATION_REQUIRED");
    }

    // 2nd message is NOT a confirmation -> blocked.
    const hist1: ThreadMessageForGate[] = [
      highValuePreview,
      { role: "user", content: "yes", toolCalls: null },
      { role: "assistant", content: "Please confirm a second time.", toolCalls: [] },
    ];
    const ambiguousSecond = evaluatePlaceOrderGate(hist1, "maybe wait", false);
    expect(ambiguousSecond.allowed).toBe(false);
    if (!ambiguousSecond.allowed) {
      expect(ambiguousSecond.code).toBe("USER_CONFIRMATION_REQUIRED");
    }

    // 2nd clear confirmation -> allowed with confirmedHighValue=true.
    const second = evaluatePlaceOrderGate(hist1, "yes confirm", false);
    expect(second.allowed).toBe(true);
    if (second.allowed) {
      expect(second.confirmedHighValue).toBe(true);
    }
  });
});

describe("configurable LLM provider and error classification", () => {
  it("validates required API keys per provider and classifies rate-limit/auth/timeout errors", () => {
    expect(() => createLanguageModel({ provider: "google" })).toThrow(/GOOGLE_GENERATIVE_AI_API_KEY/);
    expect(() => createLanguageModel({ provider: "openai" })).toThrow(/OPENAI_API_KEY/);
    expect(() => createLanguageModel({ provider: "groq" })).toThrow(/GROQ_API_KEY/);
    expect(() => createLanguageModel({ provider: "openrouter" })).toThrow(/OPENROUTER_API_KEY/);

    expect(classifyLlmError({ statusCode: 429, message: "RESOURCE_EXHAUSTED" }).code).toBe(
      "LLM_RATE_LIMITED",
    );
    expect(classifyLlmError({ statusCode: 401, message: "Invalid API key" }).code).toBe(
      "LLM_AUTH_ERROR",
    );
    expect(
      classifyLlmError({
        statusCode: 404,
        message: "This model models/gemini-2.5-flash is no longer available to new users.",
      }).code,
    ).toBe("LLM_MODEL_NOT_FOUND");
    expect(classifyLlmError(new Error("Request timed out")).code).toBe("LLM_TIMEOUT");
  });
});

describe("MCP HTTP tool bridge and SSE live order tracking", () => {
  let pglite: PGlite;
  let db: DbClient;
  let httpServer: Server;
  let baseUrl: string;
  let currentNow = new Date("2026-12-26T20:00:00.000Z");

  beforeAll(async () => {
    pglite = new PGlite();
    const drizzleDb = drizzle(pglite, { schema });
    await migrate(drizzleDb, { migrationsFolder: MIGRATIONS_FOLDER });
    db = drizzleDb as unknown as DbClient;
    await seedCatalog(db, DATASET_DIR);

    const app = createApp({
      db,
      corsOrigins: ["*"],
      isProduction: false,
      sessionTtlHours: 24,
      evalTokenTtlHours: 24,
      evalTokenEnabled: true,
      evalTokenRateLimitMax: 100,
      evalTokenRateLimitWindowMs: 60_000,
      simStepSeconds: 15,
      ssePollMs: 100,
      sseMaxDurationMs: 2_000,
      now: () => currentNow,
    });

    await new Promise<void>((resolve) => {
      httpServer = app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      httpServer.close((err) => (err ? reject(err) : resolve()));
    });
    await pglite.close();
  });

  it("uses MCP over HTTP end-to-end, blocks unconfirmed/high-value orders in server code, and streams SSE order status", async () => {
    currentNow = new Date("2026-12-26T20:00:00.000Z");
    const evalRes = await request(baseUrl).post("/api/eval/token").send({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });
    const token = evalRes.body.token as string;
    const otherRes = await request(baseUrl).post("/api/eval/token").send({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });
    const otherToken = otherRes.body.token as string;

    // Turn 1: add 10x D0001 (> ₹2,000), preview, and try to place_order in SAME turn -> BLOCKED!
    const bridge1 = await createMcpHttpToolBridge({
      mcpUrl: `${baseUrl}/mcp`,
      bearerToken: token,
      history: [],
      latestUserMessage: "order 10 mysore masala dosas",
    });
    try {
      expect(Object.keys(bridge1.tools)).toEqual(
        expect.arrayContaining(["add_to_cart", "update_cart_item", "remove_from_cart", "preview_order", "place_order"]),
      );
      const exec = (name: string, args: Record<string, unknown>) =>
        (bridge1.tools[name] as { execute: (a: Record<string, unknown>) => Promise<unknown> }).execute(args);

      await exec("add_to_cart", { dish_id: "D0001", quantity: 10 });
      const preview = (await exec("preview_order", {})) as { confirmation_id: string; total_amount: number };
      expect(preview.total_amount).toBeGreaterThan(2000);

      const blockedSameTurn = (await exec("place_order", {
        confirmation_id: preview.confirmation_id,
        confirm_high_value: true,
      })) as { error?: { code: string } };
      expect(blockedSameTurn.error?.code).toBe("USER_CONFIRMATION_REQUIRED");
    } finally {
      await bridge1.close();
    }

    // Turn 2: 1st "yes" after high-value preview -> BLOCKED (requires 2nd confirmation).
    const historyAfterPreview: ThreadMessageForGate[] = [
      { role: "user", content: "order 10 mysore masala dosas", toolCalls: null },
      { role: "assistant", content: "Preview ready.", toolCalls: bridge1.toolCallsTrace },
    ];
    const bridge2 = await createMcpHttpToolBridge({
      mcpUrl: `${baseUrl}/mcp`,
      bearerToken: token,
      history: historyAfterPreview,
      latestUserMessage: "yes",
    });
    try {
      const exec = (name: string, args: Record<string, unknown>) =>
        (bridge2.tools[name] as { execute: (a: Record<string, unknown>) => Promise<unknown> }).execute(args);

      const blockedFirstYes = (await exec("place_order", {
        confirm_high_value: true,
      })) as { error?: { code: string } };
      expect(blockedFirstYes.error?.code).toBe("HIGH_VALUE_SECOND_CONFIRMATION_REQUIRED");
    } finally {
      await bridge2.close();
    }

    // Turn 3: 2nd "yes" -> ALLOWED, places order via MCP HTTP and refreshes cart!
    let placedOrderId = "";
    let cartRefreshed = false;
    const historyAfterFirstYes: ThreadMessageForGate[] = [
      ...historyAfterPreview,
      { role: "user", content: "yes", toolCalls: null },
      { role: "assistant", content: "Confirm a second time?", toolCalls: bridge2.toolCallsTrace },
    ];
    const bridge3 = await createMcpHttpToolBridge({
      mcpUrl: `${baseUrl}/mcp`,
      bearerToken: token,
      history: historyAfterFirstYes,
      latestUserMessage: "yes confirm",
      onOrderPlaced: (ord) => {
        placedOrderId = (ord as { id: string }).id;
      },
      onCartUpdated: () => {
        cartRefreshed = true;
      },
    });
    try {
      const exec = (name: string, args: Record<string, unknown>) =>
        (bridge3.tools[name] as { execute: (a: Record<string, unknown>) => Promise<unknown> }).execute(args);
      const order = (await exec("place_order", {})) as { id: string; status: string };
      expect(order.status).toBe("PLACED");
      expect(placedOrderId).toBe(order.id);
      expect(cartRefreshed).toBe(true);
    } finally {
      await bridge3.close();
    }

    // Another user cannot subscribe to this order's SSE stream.
    const forbiddenStream = await fetch(`${baseUrl}/api/orders/${placedOrderId}/stream`, {
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    expect(forbiddenStream.status).toBe(404);

    // Owner receives live SSE status transitions.
    const streamRes = await fetch(`${baseUrl}/api/orders/${placedOrderId}/stream`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain("text/event-stream");

    // Advance simulated clock while SSE polls every 100ms.
    const timer = setInterval(() => {
      currentNow = new Date(currentNow.getTime() + 15_000);
    }, 120);

    try {
      const bodyText = await streamRes.text();
      expect(bodyText).toContain('"status":"PLACED"');
      expect(bodyText).toContain('"status":"DELIVERED"');
      expect(bodyText).toContain("event: done");
    } finally {
      clearInterval(timer);
    }
  });
});
