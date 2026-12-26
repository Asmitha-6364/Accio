import { DomainError } from "../errors.js";
import { KNOWN_ALLERGENS, normalizeAllergen, normalizeAllergens } from "../schemas/common.js";
import type { GuardrailCheckResult } from "./diet.js";

const KNOWN_ALLERGEN_SET: ReadonlySet<string> = new Set(KNOWN_ALLERGENS);

export interface DishAllergenInfo {
  readonly id: string;
  readonly name: string;
  readonly allergens: readonly string[] | null | undefined;
}

const UNCLEAR_ALLERGEN_PATTERN =
  /\?|^(?:-|n\/?a|none_specified|varies|other)$|\b(?:unknown|unclear|unsure|not\s+sure|tbd|unverified|unconfirmed|pending|missing|possibly|depends|ask\s+(?:the\s+)?kitchen|check\s+with|cross[\s_-]?contaminat\w*|may[\s_-]?contain|trace[sd]?)\b/i;

export function isUnclearAllergenToken(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return true;
  }
  return UNCLEAR_ALLERGEN_PATTERN.test(trimmed);
}

/**
 * Checks whether a dish is safe against a user's declared allergens.
 *
 * Fail-closed policy:
 * - If the dish's allergen array is missing (`null` / `undefined` / non-array),
 *   reject with `ALLERGEN_DATA_UNCLEAR` whenever the user has any allergen declared.
 * - If any allergen entry is blank or contains unclear markers (e.g., "unknown",
 *   "may_contain_peanut", "traces", "tbd"), reject with `ALLERGEN_DATA_UNCLEAR`
 *   whenever the user has any allergen declared.
 * - If any normalized dish allergen matches any normalized user allergen, reject
 *   with `ALLERGEN_CONFLICT`.
 * - Note: An explicit empty array `[]` means the catalog explicitly declares no
 *   known allergens (e.g. Idli Sambar) and is permitted.
 */
export function checkAllergenSafety(
  userAllergens: readonly string[],
  dish: DishAllergenInfo,
): GuardrailCheckResult {
  const normalizedUserAllergens = normalizeAllergens(userAllergens);
  if (normalizedUserAllergens.length === 0) {
    return { allowed: true };
  }

  if (!Array.isArray(dish.allergens)) {
    return {
      allowed: false,
      error: new DomainError(
        "ALLERGEN_DATA_UNCLEAR",
        `Cannot safely serve ${dish.name} (${dish.id}): allergen data is missing for a user with allergies (${normalizedUserAllergens.join(", ")})`,
        422,
        {
          dish_id: dish.id,
          dish_name: dish.name,
          user_allergens: normalizedUserAllergens,
          reason: "missing_allergen_array",
        },
      ),
    };
  }

  const userSet = new Set(normalizedUserAllergens);
  const normalizedDishAllergens: string[] = [];
  for (const entry of dish.allergens) {
    if (typeof entry !== "string" || isUnclearAllergenToken(entry)) {
      return {
        allowed: false,
        error: new DomainError(
          "ALLERGEN_DATA_UNCLEAR",
          `Cannot safely serve ${dish.name} (${dish.id}): allergen information is unclear ("${String(entry)}") for a user with allergies (${normalizedUserAllergens.join(", ")})`,
          422,
          {
            dish_id: dish.id,
            dish_name: dish.name,
            user_allergens: normalizedUserAllergens,
            unclear_entry: String(entry),
            reason: "unclear_allergen_entry",
          },
        ),
      };
    }
    const normalized = normalizeAllergen(entry);
    // Fail closed if a dish carries an unrecognized allergen label outside the canonical vocabulary
    // (unless it directly matches a user-declared allergen, which triggers ALLERGEN_CONFLICT).
    if (!KNOWN_ALLERGEN_SET.has(normalized) && !userSet.has(normalized)) {
      return {
        allowed: false,
        error: new DomainError(
          "ALLERGEN_DATA_UNCLEAR",
          `Cannot safely serve ${dish.name} (${dish.id}): unrecognized allergen label ("${entry}") for a user with allergies (${normalizedUserAllergens.join(", ")})`,
          422,
          {
            dish_id: dish.id,
            dish_name: dish.name,
            user_allergens: normalizedUserAllergens,
            unclear_entry: entry,
            reason: "unrecognized_allergen_label",
          },
        ),
      };
    }
    normalizedDishAllergens.push(normalized);
  }

  const conflicts = normalizedDishAllergens.filter((a) => userSet.has(a));
  if (conflicts.length > 0) {
    const uniqueConflicts = [...new Set(conflicts)];
    return {
      allowed: false,
      error: new DomainError(
        "ALLERGEN_CONFLICT",
        `${dish.name} (${dish.id}) contains restricted allergen(s): ${uniqueConflicts.join(", ")}`,
        422,
        {
          dish_id: dish.id,
          dish_name: dish.name,
          conflicting_allergens: uniqueConflicts,
          user_allergens: normalizedUserAllergens,
          dish_allergens: normalizedDishAllergens,
        },
      ),
    };
  }

  return { allowed: true };
}

export function assertAllergenSafety(
  userAllergens: readonly string[],
  dish: DishAllergenInfo,
): void {
  const check = checkAllergenSafety(userAllergens, dish);
  if (!check.allowed && check.error) {
    throw check.error;
  }
}
