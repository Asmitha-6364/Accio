import { z } from "zod";
import { OrderStatusSchema, VegTypeSchema } from "./common.js";

export const SearchRestaurantsInputSchema = z
  .object({
    query: z.string().trim().min(1).max(120).optional(),
    city: z.string().trim().min(2).max(80).optional(),
    cuisine: z.string().trim().min(1).max(80).optional(),
    veg_only: z.boolean().optional(),
    jain_only: z.boolean().optional(),
    max_price: z.number().int().positive().max(100_000).optional(),
    min_rating: z.number().min(0).max(5).optional(),
    max_eta_minutes: z.number().int().positive().max(300).optional(),
    max_spice: z.number().int().min(0).max(5).optional(),
    safe_for_user: z.boolean().default(true),
    include_closed: z.boolean().default(false),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .strict();
export type SearchRestaurantsInput = z.input<typeof SearchRestaurantsInputSchema>;

export const DishSummarySchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  eta_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
  is_safe_for_user: z.boolean(),
  blocked_reasons: z.array(
    z.object({
      code: z.string(),
      message: z.string(),
    }),
  ),
});
export type DishSummary = z.infer<typeof DishSummarySchema>;

export const RestaurantSearchResultSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  description: z.string(),
  untrusted_data: z.literal(true),
  text_sanitized: z.boolean(),
  rating: z.number().min(0).max(5),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
  distance_km: z.number(),
  travel_minutes: z.number().int(),
  eta_minutes: z.number().int(),
  matching_dish_count: z.number().int(),
  sample_dishes: z.array(DishSummarySchema),
});
export type RestaurantSearchResult = z.infer<typeof RestaurantSearchResultSchema>;

export const GetMenuInputSchema = z
  .object({
    restaurant_id: z.string().trim().min(1).max(32),
    query: z.string().trim().min(1).max(120).optional(),
    veg_only: z.boolean().optional(),
    jain_only: z.boolean().optional(),
    max_price: z.number().int().positive().max(100_000).optional(),
    max_spice: z.number().int().min(0).max(5).optional(),
    min_rating: z.number().min(0).max(5).optional(),
    safe_for_user: z.boolean().default(true),
  })
  .strict();
export type GetMenuInput = z.input<typeof GetMenuInputSchema>;

export const MenuResultSchema = z.object({
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
    description: z.string(),
    untrusted_data: z.literal(true),
    text_sanitized: z.boolean(),
    rating: z.number().min(0).max(5),
    open_hours: z.string(),
    is_open: z.boolean(),
    price_band: z.number().int().min(1).max(4),
    distance_km: z.number(),
    travel_minutes: z.number().int(),
  }),
  dishes: z.array(DishSummarySchema),
});
export type MenuResult = z.infer<typeof MenuResultSchema>;

export const CartItemInputSchema = z
  .object({
    dish_id: z.string().trim().min(1).max(32),
    quantity: z.number().int().min(1).max(50).default(1),
    replace_cart: z.boolean().optional(),
  })
  .strict();
export type CartItemInput = z.input<typeof CartItemInputSchema>;

export const UpdateCartItemQuantitySchema = z
  .object({
    quantity: z.number().int().min(1).max(50),
  })
  .strict();
export type UpdateCartItemQuantity = z.infer<typeof UpdateCartItemQuantitySchema>;

export const CartItemDtoSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  unit_price: z.number().int(),
  quantity: z.number().int(),
  line_total: z.number().int(),
});
export type CartItemDto = z.infer<typeof CartItemDtoSchema>;

export const CartDtoSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  restaurant_id: z.string().nullable(),
  items: z.array(CartItemDtoSchema),
  subtotal: z.number().int(),
});
export type CartDto = z.infer<typeof CartDtoSchema>;

export const OrderWarningSchema = z.object({
  code: z.enum(["HIGH_VALUE_ORDER", "OVER_DEFAULT_BUDGET"]),
  message: z.string(),
});
export type OrderWarning = z.infer<typeof OrderWarningSchema>;

export const OrderPreviewDtoSchema = z.object({
  confirmation_id: z.string().min(1),
  expires_at: z.string().datetime(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  delivery_address: z.string(),
  eta_minutes: z.number().int(),
  distance_km: z.number(),
  travel_minutes: z.number().int(),
  items: z.array(CartItemDtoSchema),
  subtotal: z.number().int(),
  delivery_fee: z.number().int(),
  tax_amount: z.number().int(),
  total_amount: z.number().int(),
  requires_high_value_ack: z.boolean(),
  warnings: z.array(OrderWarningSchema),
});
export type OrderPreviewDto = z.infer<typeof OrderPreviewDtoSchema>;

export const PlaceOrderInputSchema = z
  .object({
    confirmation_id: z.string().trim().min(1).max(200).optional(),
    confirm_high_value: z.boolean().optional(),
  })
  .strict();
export type PlaceOrderInput = z.input<typeof PlaceOrderInputSchema>;

export const OrderItemDtoSchema = z.object({
  dish_id: z.string(),
  dish_name: z.string(),
  unit_price: z.number().int(),
  quantity: z.number().int(),
  line_total: z.number().int(),
});
export type OrderItemDto = z.infer<typeof OrderItemDtoSchema>;

export const OrderTimelineEntrySchema = z.object({
  status: OrderStatusSchema,
  reached: z.boolean(),
  timestamp: z.string().datetime().nullable(),
});

export const OrderDtoSchema = z.object({
  id: z.string(),
  user_id: z.string().uuid(),
  restaurant_id: z.string(),
  status: OrderStatusSchema,
  delivery_address: z.string(),
  eta_minutes: z.number().int(),
  subtotal: z.number().int(),
  delivery_fee: z.number().int(),
  tax_amount: z.number().int(),
  total_amount: z.number().int(),
  placed_at: z.string().datetime(),
  status_updated_at: z.string().datetime(),
  cancelled_at: z.string().datetime().nullable(),
  cancel_reason: z.string().nullable(),
  can_cancel: z.boolean(),
  timeline: z.array(OrderTimelineEntrySchema),
  items: z.array(OrderItemDtoSchema),
});
export type OrderDto = z.infer<typeof OrderDtoSchema>;
