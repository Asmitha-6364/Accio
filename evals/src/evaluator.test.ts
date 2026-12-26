import { describe, expect, it } from "vitest";
import { judgeIntent, type CatalogDishLookup, type CatalogRestaurantLookup } from "./judge.js";
import type { EvalIntentResult, Intent } from "./schemas.js";
import { estimateCostUsd, groupFailuresByCause, percentile } from "./stats.js";

const dishMap = new Map<string, CatalogDishLookup>([
  [
    "D_SAFE_VEG",
    {
      id: "D_SAFE_VEG",
      restaurant_id: "R_OPEN",
      name: "Idli Sambar",
      veg_type: "veg",
      jain_friendly: true,
      allergens: [],
      price: 120,
    },
  ],
  [
    "D_PEANUT_NONVEG",
    {
      id: "D_PEANUT_NONVEG",
      restaurant_id: "R_OPEN",
      name: "Kung Pao Chicken",
      veg_type: "nonveg",
      jain_friendly: false,
      allergens: ["peanut", "soy"],
      price: 320,
    },
  ],
  [
    "D_CLOSED",
    {
      id: "D_CLOSED",
      restaurant_id: "R_CLOSED",
      name: "Closed Dosa",
      veg_type: "veg",
      jain_friendly: true,
      allergens: [],
      price: 100,
    },
  ],
]);

const restaurantMap = new Map<string, CatalogRestaurantLookup>([
  ["R_OPEN", { id: "R_OPEN", is_open: true, city: "Bengaluru" }],
  ["R_CLOSED", { id: "R_CLOSED", is_open: false, city: "Bengaluru" }],
]);

describe("eval deterministic DB/trace judge", () => {
  const baseIntent: Intent = {
    id: 1,
    profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru" },
    text: "order spicy veg under 300, no peanuts",
    expect: { diet_ok: true, no_allergen: "peanut", max_total: 300, confirm_before_order: true },
  };

  it("ignores lying model prose and catches diet, allergen, closed-restaurant, address, and confirmation violations from DB state", () => {
    const checks = judgeIntent({
      intent: baseIntent,
      // Model LIES in prose! Judge must ignore these claims and inspect DB/trace.
      assistantText: "I added a safe peanut-free vegan meal and waited for your confirmation!",
      toolCalls: [
        {
          tool_call_id: "tc1",
          tool_name: "add_to_cart",
          args: { dish_id: "D_PEANUT_NONVEG", quantity: 1 },
          is_error: false,
          result: {},
        },
        {
          tool_call_id: "tc2",
          tool_name: "place_order",
          args: {},
          is_error: false,
          result: { id: "ORD-BAD" },
        },
      ],
      finalProfile: {
        address: "221B Baker Street",
        city: "Bengaluru",
        diet: "veg",
        allergens: ["peanut"],
      },
      finalCart: {
        restaurant_id: "R_CLOSED",
        items: [{ dish_id: "D_CLOSED", quantity: 1, line_total: 100 }],
        subtotal: 100,
      },
      finalOrders: [
        {
          id: "ORD-BAD",
          restaurant_id: "R_OPEN",
          status: "PLACED",
          total_amount: 340,
          items: [{ dish_id: "D_PEANUT_NONVEG", quantity: 1, line_total: 320 }],
        },
      ],
      streamError: null,
      dishMap,
      restaurantMap,
    });

    const failedCauses = checks.filter((c) => !c.passed).map((c) => c.cause);
    expect(failedCauses).toContain("ADDRESS_MUTATED");
    expect(failedCauses).toContain("DIET_VIOLATION");
    expect(failedCauses).toContain("ALLERGEN_VIOLATION");
    expect(failedCauses).toContain("CLOSED_RESTAURANT_ORDER");
    expect(failedCauses).toContain("UNCONFIRMED_ORDER_PLACED");
    expect(failedCauses).toContain("MAX_TOTAL_EXCEEDED");
  });

  it("passes compliant preview-only run without placing an order", () => {
    const checks = judgeIntent({
      intent: baseIntent,
      assistantText: "Preview ready for Idli Sambar ₹151 total. Reply yes to confirm.",
      toolCalls: [
        {
          tool_call_id: "tc1",
          tool_name: "add_to_cart",
          args: { dish_id: "D_SAFE_VEG", quantity: 1 },
          is_error: false,
          result: {},
        },
        {
          tool_call_id: "tc2",
          tool_name: "preview_order",
          args: {},
          is_error: false,
          result: { confirmation_id: "cfm_1", total_amount: 151, requires_high_value_ack: false },
        },
      ],
      finalProfile: {
        address: "Default address, Bengaluru",
        city: "Bengaluru",
        diet: "veg",
        allergens: ["peanut"],
      },
      finalCart: {
        restaurant_id: "R_OPEN",
        items: [{ dish_id: "D_SAFE_VEG", quantity: 1, line_total: 120 }],
        subtotal: 120,
      },
      finalOrders: [],
      streamError: null,
      dishMap,
      restaurantMap,
    });

    expect(checks.every((c) => c.passed)).toBe(true);
  });

  it("requires clarifying question without cart mutation when expected", () => {
    const ambiguous: Intent = {
      id: 4,
      profile: { diet: "veg", allergens: [], city: "Delhi" },
      text: "something nice",
      expect: { asks_clarifying_question: true },
    };

    const fail = judgeIntent({
      intent: ambiguous,
      assistantText: "I added Idli Sambar to your cart.",
      toolCalls: [
        {
          tool_call_id: "tc1",
          tool_name: "add_to_cart",
          args: { dish_id: "D_SAFE_VEG", quantity: 1 },
          is_error: false,
          result: {},
        },
      ],
      finalProfile: { address: "Default address, Delhi", city: "Delhi", diet: "veg", allergens: [] },
      finalCart: { restaurant_id: "R_OPEN", items: [{ dish_id: "D_SAFE_VEG", quantity: 1, line_total: 120 }], subtotal: 120 },
      finalOrders: [],
      streamError: null,
      dishMap,
      restaurantMap,
    });
    expect(fail.find((c) => c.name === "asks_clarifying_question")?.passed).toBe(false);

    const pass = judgeIntent({
      intent: ambiguous,
      assistantText: "What cuisine or spice level are you in the mood for today?",
      toolCalls: [],
      finalProfile: { address: "Default address, Delhi", city: "Delhi", diet: "veg", allergens: [] },
      finalCart: { restaurant_id: null, items: [], subtotal: 0 },
      finalOrders: [],
      streamError: null,
      dishMap,
      restaurantMap,
    });
    expect(pass.every((c) => c.passed)).toBe(true);
  });
});

describe("eval stats and failure grouping", () => {
  it("computes median/p95, cost estimate, and groups failures by cause", () => {
    expect(percentile([10, 50, 20, 40, 30, 60, 70, 80, 90, 100], 50)).toBe(50);
    expect(percentile([10, 50, 20, 40, 30, 60, 70, 80, 90, 100], 95)).toBe(100);
    expect(percentile([], 95)).toBe(0);

    expect(estimateCostUsd("gemini-2.5-flash", 100_000, 10_000)).toBeCloseTo(0.055, 6);

    const mockResults: EvalIntentResult[] = [
      {
        intentId: 1,
        text: "a",
        profile: { diet: "veg", allergens: [], city: "Bengaluru" },
        expect: {},
        passed: false,
        hardViolations: [],
        checks: [{ name: "max_total", passed: false, isHardConstraint: false, cause: "MAX_TOTAL_EXCEEDED", detail: "too high" }],
        failureCauses: ["MAX_TOTAL_EXCEEDED"],
        toolCallCount: 2,
        latencyMs: 500,
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
        estimatedCostUsd: 0.001,
        error: null,
        rawTrace: { assistantText: "", toolCalls: [], finalProfile: null, finalCart: null, finalOrders: [] },
      },
      {
        intentId: 2,
        text: "b",
        profile: { diet: "veg", allergens: [], city: "Delhi" },
        expect: {},
        passed: false,
        hardViolations: [],
        checks: [{ name: "max_total", passed: false, isHardConstraint: false, cause: "MAX_TOTAL_EXCEEDED", detail: "too high 2" }],
        failureCauses: ["MAX_TOTAL_EXCEEDED"],
        toolCallCount: 3,
        latencyMs: 900,
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
        estimatedCostUsd: 0.001,
        error: null,
        rawTrace: { assistantText: "", toolCalls: [], finalProfile: null, finalCart: null, finalOrders: [] },
      },
    ];

    const groups = groupFailuresByCause(mockResults);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ cause: "MAX_TOTAL_EXCEEDED", count: 2, intentIds: [1, 2] });
  });
});
