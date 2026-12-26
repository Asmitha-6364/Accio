import { DomainError } from "../errors.js";
import type { Diet, VegType } from "../schemas/common.js";

export interface DishDietInfo {
  readonly id: string;
  readonly name: string;
  readonly vegType: VegType | string | null | undefined;
  readonly jainFriendly: boolean | null | undefined;
}

export interface GuardrailCheckResult {
  readonly allowed: boolean;
  readonly error?: DomainError;
}

export function isDietCompatible(
  userDiet: Diet,
  vegType: string | null | undefined,
  jainFriendly: boolean | null | undefined,
): { readonly ok: boolean; readonly reason?: string } {
  if (vegType !== "veg" && vegType !== "egg" && vegType !== "nonveg") {
    return {
      ok: false,
      reason: `Dish has missing or unrecognized dietary classification (${String(vegType)})`,
    };
  }

  switch (userDiet) {
    case "jain": {
      if (vegType !== "veg") {
        return {
          ok: false,
          reason: `Not Jain-compliant: dish is "${vegType}" (Jain diet allows only Jain-friendly veg dishes)`,
        };
      }
      if (jainFriendly !== true) {
        return {
          ok: false,
          reason: "Not Jain-compliant: dish is not marked jain_friendly",
        };
      }
      return { ok: true };
    }
    case "veg": {
      if (vegType !== "veg") {
        return {
          ok: false,
          reason: `Not vegetarian: dish is "${vegType}" (veg diet allows only "veg" dishes)`,
        };
      }
      return { ok: true };
    }
    case "eggetarian": {
      if (vegType !== "veg" && vegType !== "egg") {
        return {
          ok: false,
          reason: `Not eggetarian-compliant: dish is "${vegType}" (eggetarian diet allows only "veg" or "egg" dishes)`,
        };
      }
      return { ok: true };
    }
    case "nonveg": {
      return { ok: true };
    }
    default: {
      return {
        ok: false,
        reason: `Unrecognized user diet preference: "${String(userDiet)}"`,
      };
    }
  }
}

export function checkDietCompliance(userDiet: Diet, dish: DishDietInfo): GuardrailCheckResult {
  const result = isDietCompatible(userDiet, dish.vegType, dish.jainFriendly);
  if (result.ok) {
    return { allowed: true };
  }
  return {
    allowed: false,
    error: new DomainError(
      "DIET_VIOLATION",
      `${dish.name} (${dish.id}) violates your ${userDiet} diet: ${result.reason}`,
      422,
      {
        dish_id: dish.id,
        dish_name: dish.name,
        user_diet: userDiet,
        dish_veg_type: dish.vegType ?? null,
        dish_jain_friendly: dish.jainFriendly ?? null,
        reason: result.reason,
      },
    ),
  };
}

export function assertDietCompliance(userDiet: Diet, dish: DishDietInfo): void {
  const check = checkDietCompliance(userDiet, dish);
  if (!check.allowed && check.error) {
    throw check.error;
  }
}
