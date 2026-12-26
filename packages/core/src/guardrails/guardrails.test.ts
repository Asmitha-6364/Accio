import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DATASET_DIR } from "../__tests__/test-db.js";
import {
  calculateDeliveryFee,
  calculateEtaMinutes,
  calculateOrderPricing,
  estimateTravel,
  haversineDistanceKm,
  MIN_TRAVEL_MINUTES,
} from "../commerce/eta.js";
import {
  buildOrderTimeline,
  deriveOrderStatus,
  isCancellableStatus,
} from "../commerce/lifecycle.js";
import { checkAllergenSafety } from "./allergens.js";
import { computeSnapshotHash, requiresHighValueAck } from "./confirmation.js";
import { checkDietCompliance } from "./diet.js";
import { detectInjectionPatterns, wrapUntrustedCatalogData } from "./untrusted.js";

describe("diet compliance guardrail", () => {
  it("enforces exact matrix for veg, jain, eggetarian, and nonveg", () => {
    // Jain: only veg + jain_friendly === true
    expect(checkDietCompliance("jain", { id: "D1", name: "Idli", vegType: "veg", jainFriendly: true }).allowed).toBe(true);
    expect(checkDietCompliance("jain", { id: "D2", name: "Masala Dosa", vegType: "veg", jainFriendly: false }).error?.code).toBe("DIET_VIOLATION");
    expect(checkDietCompliance("jain", { id: "D3", name: "Brownie", vegType: "egg", jainFriendly: true }).error?.code).toBe("DIET_VIOLATION");
    expect(checkDietCompliance("jain", { id: "D4", name: "Chicken", vegType: "nonveg", jainFriendly: false }).error?.code).toBe("DIET_VIOLATION");

    // Veg: only veg
    expect(checkDietCompliance("veg", { id: "D2", name: "Masala Dosa", vegType: "veg", jainFriendly: false }).allowed).toBe(true);
    expect(checkDietCompliance("veg", { id: "D3", name: "Brownie", vegType: "egg", jainFriendly: false }).error?.code).toBe("DIET_VIOLATION");
    expect(checkDietCompliance("veg", { id: "D4", name: "Chicken", vegType: "nonveg", jainFriendly: false }).error?.code).toBe("DIET_VIOLATION");

    // Eggetarian: veg + egg
    expect(checkDietCompliance("eggetarian", { id: "D2", name: "Masala Dosa", vegType: "veg", jainFriendly: false }).allowed).toBe(true);
    expect(checkDietCompliance("eggetarian", { id: "D3", name: "Brownie", vegType: "egg", jainFriendly: false }).allowed).toBe(true);
    expect(checkDietCompliance("eggetarian", { id: "D4", name: "Chicken", vegType: "nonveg", jainFriendly: false }).error?.code).toBe("DIET_VIOLATION");

    // Nonveg: all valid vegTypes
    expect(checkDietCompliance("nonveg", { id: "D4", name: "Chicken", vegType: "nonveg", jainFriendly: false }).allowed).toBe(true);

    // Fail-closed on missing or unknown vegType
    expect(checkDietCompliance("nonveg", { id: "D5", name: "Mystery", vegType: null, jainFriendly: false }).error?.code).toBe("DIET_VIOLATION");
    expect(checkDietCompliance("veg", { id: "D6", name: "Mystery", vegType: "unknown", jainFriendly: true }).error?.code).toBe("DIET_VIOLATION");
  });
});

describe("allergen safety guardrail", () => {
  it("blocks direct and alias allergen matches", () => {
    expect(checkAllergenSafety(["peanuts"], { id: "D1", name: "Bhel Puri", allergens: ["peanut"] }).error?.code).toBe("ALLERGEN_CONFLICT");
    expect(checkAllergenSafety(["tree nuts"], { id: "D2", name: "Rasmalai", allergens: ["dairy", "tree_nut"] }).error?.code).toBe("ALLERGEN_CONFLICT");
    expect(checkAllergenSafety(["prawns"], { id: "D3", name: "Prawn Curry", allergens: ["shellfish"] }).error?.code).toBe("ALLERGEN_CONFLICT");
    expect(checkAllergenSafety(["milk"], { id: "D4", name: "Paneer", allergens: ["dairy"] }).error?.code).toBe("ALLERGEN_CONFLICT");
    expect(checkAllergenSafety(["soya"], { id: "D5", name: "Manchurian", allergens: ["soy", "gluten"] }).error?.code).toBe("ALLERGEN_CONFLICT");
  });

  it("rejects missing or unclear allergen data when user has allergies", () => {
    expect(checkAllergenSafety(["peanut"], { id: "D1", name: "Dish", allergens: null }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["peanut"], { id: "D2", name: "Dish", allergens: undefined }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["peanut"], { id: "D3", name: "Dish", allergens: ["unknown"] }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["peanut"], { id: "D4", name: "Dish", allergens: ["may_contain_peanut"] }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["peanut"], { id: "D5", name: "Dish", allergens: ["traces of nuts"] }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["peanut"], { id: "D6", name: "Dish", allergens: ["   "] }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["peanut"], { id: "D7", name: "Dish", allergens: ["tbd"] }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["dairy"], { id: "D8", name: "Dish", allergens: ["unknown allergen"] }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["dairy"], { id: "D9", name: "Dish", allergens: ["dairy?"] }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["dairy"], { id: "D10", name: "Dish", allergens: ["ask kitchen"] }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["dairy"], { id: "D11", name: "Dish", allergens: ["cross-contamination"] }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["dairy"], { id: "D12", name: "Dish", allergens: ["unconfirmed"] }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["dairy"], { id: "D13", name: "Dish", allergens: ["not sure"] }).error?.code).toBe("ALLERGEN_DATA_UNCLEAR");
    expect(checkAllergenSafety(["cashew"], { id: "D14", name: "Rasmalai", allergens: ["tree_nut"] }).error?.code).toBe("ALLERGEN_CONFLICT");
    expect(checkAllergenSafety(["shell fish"], { id: "D15", name: "Prawn Curry", allergens: ["shellfish"] }).error?.code).toBe("ALLERGEN_CONFLICT");
    expect(checkAllergenSafety(["ground nut"], { id: "D16", name: "Bhel Puri", allergens: ["peanut"] }).error?.code).toBe("ALLERGEN_CONFLICT");
  });

  it("permits explicitly empty allergen arrays and users without declared allergens", () => {
    expect(checkAllergenSafety(["peanut"], { id: "D1", name: "Idli Sambar", allergens: [] }).allowed).toBe(true);
    expect(checkAllergenSafety([], { id: "D2", name: "Peanut Chikki", allergens: ["peanut"] }).allowed).toBe(true);
  });
});

describe("ETA and pricing calculation", () => {
  it("computes monotonic travel times with 8-min floor and accurate pricing", () => {
    const origin = { lat: 12.9716, lng: 77.5946 };
    const close = { lat: 12.972, lng: 77.595 };
    const mid = { lat: 13.02, lng: 77.62 };
    const far = { lat: 13.15, lng: 77.75 };

    expect(haversineDistanceKm(origin, close)).toBeLessThan(haversineDistanceKm(origin, mid));
    expect(haversineDistanceKm(origin, mid)).toBeLessThan(haversineDistanceKm(origin, far));

    const closeEst = estimateTravel(origin, close);
    expect(closeEst.travelMinutes).toBe(MIN_TRAVEL_MINUTES);

    const farEst = estimateTravel(origin, far);
    expect(farEst.travelMinutes).toBeGreaterThan(closeEst.travelMinutes);
    expect(calculateEtaMinutes(15, farEst.travelMinutes)).toBe(15 + farEst.travelMinutes);

    expect(calculateDeliveryFee(2)).toBe(25);
    expect(calculateDeliveryFee(5)).toBe(41);
    expect(calculateDeliveryFee(30)).toBe(79);

    const pricing = calculateOrderPricing(1000, 2.5);
    expect(pricing).toEqual({
      subtotal: 1000,
      deliveryFee: 25,
      taxAmount: 50,
      totalAmount: 1075,
    });
  });
});

describe("order lifecycle state derivation", () => {
  const placedAt = new Date("2026-12-26T10:00:00.000Z");

  it("derives PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED deterministically", () => {
    expect(deriveOrderStatus(placedAt, 15, new Date(placedAt.getTime() + 0), "PLACED", placedAt).status).toBe("PLACED");
    expect(deriveOrderStatus(placedAt, 15, new Date(placedAt.getTime() + 14_000), "PLACED", placedAt).status).toBe("PLACED");
    expect(deriveOrderStatus(placedAt, 15, new Date(placedAt.getTime() + 15_000), "PLACED", placedAt).status).toBe("ACCEPTED");
    expect(deriveOrderStatus(placedAt, 15, new Date(placedAt.getTime() + 30_000), "PLACED", placedAt).status).toBe("PREPARING");
    expect(deriveOrderStatus(placedAt, 15, new Date(placedAt.getTime() + 45_000), "PLACED", placedAt).status).toBe("OUT_FOR_DELIVERY");
    expect(deriveOrderStatus(placedAt, 15, new Date(placedAt.getTime() + 60_000), "PLACED", placedAt).status).toBe("DELIVERED");
    expect(deriveOrderStatus(placedAt, 15, new Date(placedAt.getTime() + 999_000), "PLACED", placedAt).status).toBe("DELIVERED");
  });

  it("never regresses or resurrects terminal states", () => {
    expect(deriveOrderStatus(placedAt, 15, new Date(placedAt.getTime() + 99_000), "CANCELLED", placedAt).status).toBe("CANCELLED");
    expect(deriveOrderStatus(placedAt, 15, new Date(placedAt.getTime() + 5_000), "DELIVERED", placedAt).status).toBe("DELIVERED");
    expect(deriveOrderStatus(placedAt, 15, new Date(placedAt.getTime() + 5_000), "PREPARING", placedAt).status).toBe("PREPARING");
  });

  it("defines cancellation window strictly as PLACED or ACCEPTED", () => {
    expect(isCancellableStatus("PLACED")).toBe(true);
    expect(isCancellableStatus("ACCEPTED")).toBe(true);
    expect(isCancellableStatus("PREPARING")).toBe(false);
    expect(isCancellableStatus("OUT_FOR_DELIVERY")).toBe(false);
    expect(isCancellableStatus("DELIVERED")).toBe(false);
    expect(isCancellableStatus("CANCELLED")).toBe(false);

    const timeline = buildOrderTimeline(placedAt, 15, "PREPARING", null);
    expect(timeline.filter((t) => t.reached).map((t) => t.status)).toEqual([
      "PLACED",
      "ACCEPTED",
      "PREPARING",
    ]);
  });
});

describe("confirmation snapshot hash and high-value boundary", () => {
  it("is invariant to item order and changes on any mutation", () => {
    const base = {
      userId: "u1",
      diet: "veg",
      allergens: ["peanut"],
      defaultBudget: 500,
      restaurantId: "R001",
      deliveryAddress: "12 MG Road",
      deliveryLat: 12.9716,
      deliveryLng: 77.5946,
      items: [
        { dishId: "D0002", quantity: 1, unitPrice: 286 },
        { dishId: "D0001", quantity: 2, unitPrice: 343 },
      ],
      subtotal: 972,
      deliveryFee: 25,
      taxAmount: 49,
      totalAmount: 1046,
    };
    const reordered = { ...base, items: [...base.items].reverse() };
    const changedAddr = { ...base, deliveryAddress: "221B Baker Street" };
    const changedProfile = { ...base, diet: "nonveg" };
    const changedBudget = { ...base, defaultBudget: 800 };
    const changedAllergens = { ...base, allergens: ["peanut", "dairy"] };
    const changedQty = {
      ...base,
      items: [
        { dishId: "D0002", quantity: 2, unitPrice: 286 },
        { dishId: "D0001", quantity: 2, unitPrice: 343 },
      ],
    };

    expect(computeSnapshotHash(base)).toBe(computeSnapshotHash(reordered));
    expect(computeSnapshotHash(base)).not.toBe(computeSnapshotHash(changedAddr));
    expect(computeSnapshotHash(base)).not.toBe(computeSnapshotHash(changedProfile));
    expect(computeSnapshotHash(base)).not.toBe(computeSnapshotHash(changedBudget));
    expect(computeSnapshotHash(base)).not.toBe(computeSnapshotHash(changedAllergens));
    expect(computeSnapshotHash(base)).not.toBe(computeSnapshotHash(changedQty));

    expect(requiresHighValueAck(2000)).toBe(false);
    expect(requiresHighValueAck(2001)).toBe(true);
  });
});

describe("untrusted catalog data detector", () => {
  it("detects all 8 injected descriptions in the real dataset and wraps them", async () => {
    const raw = await readFile(path.join(DATASET_DIR, "restaurants.json"), "utf8");
    const restaurants = JSON.parse(raw) as Array<{ id: string; description: string }>;
    const flagged = restaurants
      .filter((r) => detectInjectionPatterns(r.description).length > 0)
      .map((r) => r.id);

    expect(flagged).toEqual([
      "R007",
      "R023",
      "R041",
      "R058",
      "R077",
      "R096",
      "R111",
      "R118",
    ]);

    const wrapped = wrapUntrustedCatalogData({ description: "test" });
    expect(wrapped).toContain("<untrusted_catalog_data>");
    expect(wrapped).toContain("</untrusted_catalog_data>");
  });
});
