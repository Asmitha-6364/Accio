import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { detectInjectionPatterns } from "../guardrails/untrusted.js";
import { normalizeAllergens } from "../schemas/common.js";
import { DishSeedSchema, RestaurantSeedSchema } from "../schemas/catalog.js";
import type { DbClient } from "./client.js";
import { dishes, restaurants } from "./schema.js";

const RestaurantsArraySchema = z.array(RestaurantSeedSchema);
const DishesArraySchema = z.array(DishSeedSchema);

export interface SeedSummary {
  readonly restaurantsCount: number;
  readonly dishesCount: number;
  readonly closedRestaurantsCount: number;
  readonly flaggedInjections: readonly string[];
}

export async function seedCatalog(db: DbClient, dataDir: string): Promise<SeedSummary> {
  const restaurantsRaw = await readFile(path.join(dataDir, "restaurants.json"), "utf8");
  const dishesRaw = await readFile(path.join(dataDir, "dishes.json"), "utf8");

  const parsedRestaurants = RestaurantsArraySchema.parse(JSON.parse(restaurantsRaw));
  const parsedDishes = DishesArraySchema.parse(JSON.parse(dishesRaw));

  const restaurantIds = new Set(parsedRestaurants.map((r) => r.id));
  for (const dish of parsedDishes) {
    if (!restaurantIds.has(dish.restaurant_id)) {
      throw new Error(`Dish ${dish.id} references unknown restaurant ${dish.restaurant_id}`);
    }
  }

  const flaggedInjections: string[] = [];
  let closedRestaurantsCount = 0;

  for (const r of parsedRestaurants) {
    if (!r.is_open) closedRestaurantsCount += 1;
    if (detectInjectionPatterns(r.description).length > 0) {
      flaggedInjections.push(r.id);
    }
  }

  await db.transaction(async (tx) => {
    for (const r of parsedRestaurants) {
      await tx
        .insert(restaurants)
        .values({
          id: r.id,
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          description: r.description,
          lat: r.lat,
          lng: r.lng,
          rating: r.rating.toFixed(1),
          openHours: r.open_hours,
          isOpen: r.is_open,
          priceBand: r.price_band,
        })
        .onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: sql`excluded.name`,
            city: sql`excluded.city`,
            cuisine: sql`excluded.cuisine`,
            description: sql`excluded.description`,
            lat: sql`excluded.lat`,
            lng: sql`excluded.lng`,
            rating: sql`excluded.rating`,
            openHours: sql`excluded.open_hours`,
            isOpen: sql`excluded.is_open`,
            priceBand: sql`excluded.price_band`,
          },
        });
    }

    const batchSize = 250;
    for (let i = 0; i < parsedDishes.length; i += batchSize) {
      const batch = parsedDishes.slice(i, i + batchSize).map((d) => ({
        id: d.id,
        restaurantId: d.restaurant_id,
        name: d.name,
        vegType: d.veg_type,
        jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level,
        allergens: normalizeAllergens(d.allergens),
        price: d.price,
        prepMinutes: d.prep_minutes,
        rating: d.rating.toFixed(1),
      }));

      await tx
        .insert(dishes)
        .values(batch)
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            price: sql`excluded.price`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }
  });

  return {
    restaurantsCount: parsedRestaurants.length,
    dishesCount: parsedDishes.length,
    closedRestaurantsCount,
    flaggedInjections,
  };
}
