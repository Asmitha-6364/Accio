import { z } from "zod";

export const DietSchema = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
export type Diet = z.infer<typeof DietSchema>;

export const VegTypeSchema = z.enum(["veg", "egg", "nonveg"]);
export type VegType = z.infer<typeof VegTypeSchema>;

export const OrderStatusSchema = z.enum([
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const TokenKindSchema = z.enum(["user", "eval", "api"]);
export type TokenKind = z.infer<typeof TokenKindSchema>;

export const KNOWN_ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export const KnownAllergenSchema = z.enum(KNOWN_ALLERGENS);
export type KnownAllergen = z.infer<typeof KnownAllergenSchema>;

const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  "ground nut": "peanut",
  "ground nuts": "peanut",
  tree_nut: "tree_nut",
  treenut: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  nuts: "tree_nut",
  nut: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
  pistachio: "tree_nut",
  pistachios: "tree_nut",
  hazelnut: "tree_nut",
  hazelnuts: "tree_nut",
  pecan: "tree_nut",
  pecans: "tree_nut",
  egg: "egg",
  eggs: "egg",
  dairy: "dairy",
  milk: "dairy",
  lactose: "dairy",
  cheese: "dairy",
  butter: "dairy",
  cream: "dairy",
  curd: "dairy",
  yogurt: "dairy",
  ghee: "dairy",
  paneer: "dairy",
  gluten: "gluten",
  wheat: "gluten",
  barley: "gluten",
  rye: "gluten",
  soy: "soy",
  soya: "soy",
  soybean: "soy",
  soybeans: "soy",
  tofu: "soy",
  shellfish: "shellfish",
  "shell fish": "shellfish",
  crustacean: "shellfish",
  crustaceans: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  crab: "shellfish",
  lobster: "shellfish",
};

export function normalizeAllergen(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, " ");
  return ALLERGEN_ALIASES[cleaned] ?? cleaned.replace(/\s+/g, "_");
}

export function normalizeAllergens(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const normalized = normalizeAllergen(item);
    if (normalized.length > 0 && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

export interface CityCoords {
  readonly lat: number;
  readonly lng: number;
}

export const CITY_CENTERS: Record<string, CityCoords> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  bangalore: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  "new delhi": { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  pune: { lat: 18.5204, lng: 73.8567 },
  chennai: { lat: 13.0827, lng: 80.2707 },
};

const DEFAULT_COORDS: CityCoords = { lat: 12.9716, lng: 77.5946 };

export function getCityCenter(city: string): CityCoords {
  return CITY_CENTERS[city.trim().toLowerCase()] ?? DEFAULT_COORDS;
}

export function normalizeCityName(city: string): string {
  const trimmed = city.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "bangalore") return "Bengaluru";
  if (lower === "new delhi") return "Delhi";
  if (lower === "bengaluru") return "Bengaluru";
  if (lower === "mumbai") return "Mumbai";
  if (lower === "delhi") return "Delhi";
  if (lower === "hyderabad") return "Hyderabad";
  if (lower === "pune") return "Pune";
  if (lower === "chennai") return "Chennai";
  return trimmed;
}
