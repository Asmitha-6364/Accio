import { z } from "zod";
import { VegTypeSchema } from "./common.js";

export const RestaurantSeedSchema = z.object({
  id: z.string().min(1).max(32),
  name: z.string().min(1).max(200),
  city: z.string().min(1).max(80),
  cuisine: z.string().min(1).max(80),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string().min(1).max(40),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});
export type RestaurantSeed = z.infer<typeof RestaurantSeedSchema>;

export const DishSeedSchema = z.object({
  id: z.string().min(1).max(32),
  restaurant_id: z.string().min(1).max(32),
  name: z.string().min(1).max(200),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string().trim().min(1).max(64)),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});
export type DishSeed = z.infer<typeof DishSeedSchema>;
