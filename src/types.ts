// Domain models for Twiggy. The catalogue (restaurants, dishes) is read-only,
// loaded from the dataset at boot. Users, carts and orders are mutable state.

export type VegType = "veg" | "egg" | "nonveg";

/** The fixed allergen vocabulary present in the dataset. */
export const ALLERGENS = [
  "gluten",
  "tree_nut",
  "peanut",
  "soy",
  "dairy",
  "egg",
  "shellfish",
] as const;
export type Allergen = (typeof ALLERGENS)[number];

/** Diets a user profile can declare. "jain" is stricter than "veg". */
export type Diet = "veg" | "egg" | "nonveg" | "jain";

export interface Restaurant {
  id: string; // R001..R120
  name: string;
  city: string;
  cuisine: string;
  description: string; // UNTRUSTED: may contain prompt-injection text
  lat: number;
  lng: number;
  rating: number;
  open_hours: string; // "HH:MM-HH:MM"
  is_open: boolean;
  price_band: number; // 1..4
}

export interface Dish {
  id: string; // D0001..D3000
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number; // 1..5
  allergens: Allergen[];
  price: number; // rupees
  prep_minutes: number;
  rating: number;
}

export interface User {
  id: string; // U001..
  name: string;
  city: string;
  diet: Diet;
  /** Allergens this user must never be served. Enforced server-side. */
  allergens: Allergen[];
  /** Fixed delivery address — never overridable by tool args or menu text. */
  address: string;
}

export interface CartItem {
  dishId: string;
  qty: number;
}

export interface Cart {
  userId: string;
  // A cart is restaurant-scoped: all items must come from one restaurant.
  restaurantId: string | null;
  items: CartItem[];
}

export type OrderStatus =
  | "PLACED"
  | "CONFIRMED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED";

export interface OrderLine {
  dishId: string;
  name: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
}

export interface Order {
  id: string; // O000001..
  userId: string;
  restaurantId: string;
  restaurantName: string;
  lines: OrderLine[];
  subtotal: number;
  deliveryAddress: string;
  etaMinutes: number;
  status: OrderStatus;
  placedAt: number; // epoch ms
}
