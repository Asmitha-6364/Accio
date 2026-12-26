export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

export const CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Pune",
  "Chennai",
] as const;

export const DIETS: ReadonlyArray<{ value: Diet; label: string; desc: string }> = [
  { value: "veg", label: "Vegetarian", desc: "veg dishes only" },
  { value: "jain", label: "Jain", desc: "veg + jain_friendly only" },
  { value: "eggetarian", label: "Eggetarian", desc: "veg and egg dishes" },
  { value: "nonveg", label: "Non-Veg", desc: "all dishes" },
];

export const ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  default_budget: number | null;
  is_eval: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApiTokenMetadata {
  id: string;
  kind: "user" | "eval" | "api";
  label: string | null;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export interface ApiTokenCreated extends ApiTokenMetadata {
  token: string;
}

export interface CartItemDto {
  dish_id: string;
  name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
}

export interface CartDto {
  id: string;
  user_id: string;
  restaurant_id: string | null;
  items: CartItemDto[];
  subtotal: number;
}

export interface OrderWarning {
  code: "HIGH_VALUE_ORDER" | "OVER_DEFAULT_BUDGET";
  message: string;
}

export interface OrderPreviewDto {
  confirmation_id: string;
  expires_at: string;
  restaurant_id: string;
  restaurant_name: string;
  delivery_address: string;
  eta_minutes: number;
  distance_km: number;
  travel_minutes: number;
  items: CartItemDto[];
  subtotal: number;
  delivery_fee: number;
  tax_amount: number;
  total_amount: number;
  requires_high_value_ack: boolean;
  warnings: OrderWarning[];
}

export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface OrderTimelineEntry {
  status: OrderStatus;
  reached: boolean;
  timestamp: string | null;
}

export interface OrderItemDto {
  dish_id: string;
  dish_name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
}

export interface OrderDto {
  id: string;
  user_id: string;
  restaurant_id: string;
  status: OrderStatus;
  delivery_address: string;
  eta_minutes: number;
  subtotal: number;
  delivery_fee: number;
  tax_amount: number;
  total_amount: number;
  placed_at: string;
  status_updated_at: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  can_cancel: boolean;
  timeline: OrderTimelineEntry[];
  items: OrderItemDto[];
}

export interface ToolCallTrace {
  tool_call_id: string;
  tool_name: string;
  args: Record<string, unknown>;
  is_error?: boolean;
  pending?: boolean;
  result?: unknown;
}

export interface ChatThread {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessageItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolCalls: ToolCallTrace[];
  streaming?: boolean;
  error?: { code: string; message: string } | null;
  orderIds?: string[];
}
