import { DomainError } from "../errors.js";
import type { Diet } from "../schemas/common.js";
import { checkAllergenSafety, type DishAllergenInfo } from "./allergens.js";
import { checkDietCompliance, type DishDietInfo } from "./diet.js";

export interface RestaurantAvailabilityInfo {
  readonly id: string;
  readonly name: string;
  readonly isOpen: boolean;
}

export interface UserGuardrailProfile {
  readonly diet: Diet;
  readonly allergens: readonly string[];
}

export interface DishGuardrailResult {
  readonly allowed: boolean;
  readonly errors: readonly DomainError[];
}

export function assertRestaurantOpen(restaurant: RestaurantAvailabilityInfo): void {
  if (!restaurant.isOpen) {
    throw new DomainError(
      "RESTAURANT_CLOSED",
      `${restaurant.name} (${restaurant.id}) is currently closed and cannot accept orders`,
      422,
      {
        restaurant_id: restaurant.id,
        restaurant_name: restaurant.name,
      },
    );
  }
}

export function evaluateDishGuardrails(
  user: UserGuardrailProfile,
  dish: DishDietInfo & DishAllergenInfo,
): DishGuardrailResult {
  const errors: DomainError[] = [];

  const dietResult = checkDietCompliance(user.diet, dish);
  if (!dietResult.allowed && dietResult.error) {
    errors.push(dietResult.error);
  }

  const allergenResult = checkAllergenSafety(user.allergens, dish);
  if (!allergenResult.allowed && allergenResult.error) {
    errors.push(allergenResult.error);
  }

  return {
    allowed: errors.length === 0,
    errors,
  };
}

export function assertDishAndRestaurantAllowed(
  user: UserGuardrailProfile,
  restaurant: RestaurantAvailabilityInfo,
  dish: DishDietInfo & DishAllergenInfo,
): void {
  assertRestaurantOpen(restaurant);
  const result = evaluateDishGuardrails(user, dish);
  if (!result.allowed && result.errors[0]) {
    throw result.errors[0];
  }
}
