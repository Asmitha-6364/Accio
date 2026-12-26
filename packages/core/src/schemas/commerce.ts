import { z } from "zod";
import { OrderStatusSchema } from "./common.js";

export const CartItemInputSchema = z
  .object({
    dish_id: z.string().trim().min(1).max(32),
    quantity: z.number().int().min(1).max(50).default(1),
    replace_cart: z.boolean().optional(),
  })
  .strict();
export type CartItemInput = z.infer<typeof CartItemInputSchema>;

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

export const OrderItemDtoSchema = z.object({
  dish_id: z.string(),
  dish_name: z.string(),
  unit_price: z.number().int(),
  quantity: z.number().int(),
  line_total: z.number().int(),
});
export type OrderItemDto = z.infer<typeof OrderItemDtoSchema>;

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
  items: z.array(OrderItemDtoSchema),
});
export type OrderDto = z.infer<typeof OrderDtoSchema>;
