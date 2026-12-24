// Business logic shared by the Commerce REST API and the MCP tools. Safety is
// enforced HERE, once, so a tool call and a REST call behave identically and
// neither relies on the LLM. All user-scoped reads/writes take the
// authenticated user; delivery address always comes from the user record,
// never from arguments or menu text.

import { dishEtaMinutes, type LatLng } from "./eta.js";
import { HIGH_VALUE_THRESHOLD, dishViolations } from "./guards.js";
import { deriveStatus, store } from "./store.js";
import type { Allergen, Cart, Diet, Dish, Order, Restaurant, User } from "./types.js";

export class ServiceError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

// ---- Views (what clients and the model see) ---------------------------------

export interface DishView {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  name: string;
  veg_type: Dish["veg_type"];
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  price: number;
  prep_minutes: number;
  rating: number;
  eta_minutes: number;
}

function userDestination(user: User): LatLng {
  const c = store.cityCentroid(user.city);
  if (c) return c;
  // Fallback: geographic mean of all restaurants.
  const n = store.restaurants.length;
  return {
    lat: store.restaurants.reduce((s, r) => s + r.lat, 0) / n,
    lng: store.restaurants.reduce((s, r) => s + r.lng, 0) / n,
  };
}

function toDishView(dish: Dish, user: User): DishView {
  const r = store.getRestaurant(dish.restaurant_id)!;
  return {
    id: dish.id,
    restaurant_id: dish.restaurant_id,
    restaurant_name: r.name,
    name: dish.name,
    veg_type: dish.veg_type,
    jain_friendly: dish.jain_friendly,
    spice_level: dish.spice_level,
    allergens: dish.allergens,
    price: dish.price,
    prep_minutes: dish.prep_minutes,
    rating: dish.rating,
    eta_minutes: dishEtaMinutes(dish.prep_minutes, r, userDestination(user)),
  };
}

/**
 * Allergens that must never reach this user: their declared profile allergens,
 * plus anything the caller additionally asked to exclude. Profile allergens are
 * non-negotiable and cannot be turned off by a tool argument.
 */
function effectiveExcluded(user: User, extra: Allergen[] = []): Allergen[] {
  return [...new Set<Allergen>([...user.allergens, ...extra])];
}

// ---- Discovery --------------------------------------------------------------

export interface RestaurantFilters {
  city?: string;
  cuisine?: string;
  query?: string;
  open_now?: boolean;
}

export function searchRestaurants(user: User, f: RestaurantFilters = {}): Restaurant[] {
  const city = f.city ?? user.city;
  const q = f.query?.toLowerCase();
  return store.restaurants.filter((r) => {
    if (city && r.city !== city) return false;
    if (f.cuisine && r.cuisine.toLowerCase() !== f.cuisine.toLowerCase()) return false;
    if (f.open_now && !r.is_open) return false;
    if (q && !(`${r.name} ${r.cuisine}`.toLowerCase().includes(q))) return false;
    return true;
  });
}

export interface DishFilters {
  diet?: Diet; // defaults to the user's diet
  exclude_allergens?: Allergen[]; // additive to the user's profile allergens
  spicy?: boolean; // true => min spice 4
  min_spice?: number;
  max_price?: number;
  max_eta_minutes?: number;
  query?: string;
  city?: string; // defaults to the user's city
  restaurant_id?: string;
}

/** Cross-restaurant dish search, safety-filtered for the user. */
export function searchDishes(user: User, f: DishFilters = {}): DishView[] {
  const diet = f.diet ?? user.diet;
  const excluded = effectiveExcluded(user, f.exclude_allergens);
  const minSpice = f.min_spice ?? (f.spicy ? 4 : undefined);
  const city = f.city ?? user.city;
  const q = f.query?.toLowerCase();

  const results: DishView[] = [];
  for (const dish of store.dishes) {
    const r = store.getRestaurant(dish.restaurant_id)!;
    if (f.restaurant_id && dish.restaurant_id !== f.restaurant_id) continue;
    if (city && r.city !== city) continue;
    if (!r.is_open) continue; // can't order from a closed restaurant
    if (dishViolations(dish, { diet, excludeAllergens: excluded }).length) continue;
    if (minSpice !== undefined && dish.spice_level < minSpice) continue;
    if (f.max_price !== undefined && dish.price > f.max_price) continue;
    if (q && !dish.name.toLowerCase().includes(q)) continue;

    const view = toDishView(dish, user);
    if (f.max_eta_minutes !== undefined && view.eta_minutes > f.max_eta_minutes) continue;
    results.push(view);
  }
  results.sort((a, b) => b.rating - a.rating);
  return results;
}

/** Full menu for one restaurant, optionally narrowed by the same filters. */
export function getMenu(user: User, restaurantId: string, f: Omit<DishFilters, "restaurant_id" | "city"> = {}) {
  const r = store.getRestaurant(restaurantId);
  if (!r) throw new ServiceError("not_found", `No restaurant ${restaurantId}`);
  // Menu listing is a read: show the restaurant's dishes with ETA, applying
  // only EXPLICIT filters (so get_menu(R001) returns the whole menu). The
  // user's own allergens are flagged per dish rather than hidden here, so the
  // agent can explain a refusal; add_to_cart still hard-blocks them.
  const excluded = effectiveExcluded(user, f.exclude_allergens);
  const minSpice = f.min_spice ?? (f.spicy ? 4 : undefined);
  const dishes = store.menuOf(restaurantId).filter((d) => {
    if (f.diet && dishViolations(d, { diet: f.diet }).length) return false;
    if (f.exclude_allergens && dishViolations(d, { excludeAllergens: f.exclude_allergens }).length) return false;
    if (minSpice !== undefined && d.spice_level < minSpice) return false;
    if (f.max_price !== undefined && d.price > f.max_price) return false;
    if (f.query && !d.name.toLowerCase().includes(f.query.toLowerCase())) return false;
    return true;
  });
  return {
    restaurant: r,
    is_open: r.is_open,
    dishes: dishes.map((d) => ({
      ...toDishView(d, user),
      unsafe_for_you: dishViolations(d, { diet: user.diet, excludeAllergens: excluded }),
    })),
  };
}

// ---- Cart -------------------------------------------------------------------

export interface CartView {
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: { dish_id: string; name: string; qty: number; unit_price: number; line_total: number }[];
  item_count: number;
  subtotal: number;
}

export function cartView(cart: Cart): CartView {
  const items = cart.items.map((it) => {
    const d = store.getDish(it.dishId)!;
    return {
      dish_id: d.id,
      name: d.name,
      qty: it.qty,
      unit_price: d.price,
      line_total: d.price * it.qty,
    };
  });
  const subtotal = items.reduce((s, it) => s + it.line_total, 0);
  const r = cart.restaurantId ? store.getRestaurant(cart.restaurantId) : null;
  return {
    restaurant_id: cart.restaurantId,
    restaurant_name: r?.name ?? null,
    items,
    item_count: items.reduce((s, it) => s + it.qty, 0),
    subtotal,
  };
}

export function getCart(user: User): CartView {
  return cartView(store.getCart(user.id));
}

export function addToCart(user: User, dishId: string, qty = 1): CartView {
  if (qty < 1) throw new ServiceError("bad_request", "qty must be >= 1");
  const dish = store.getDish(dishId);
  if (!dish) throw new ServiceError("not_found", `No dish ${dishId}`);
  const r = store.getRestaurant(dish.restaurant_id)!;
  if (!r.is_open) throw new ServiceError("restaurant_closed", `${r.name} is not accepting orders`);

  // Hard allergen block — cannot be bypassed, even if explicitly requested.
  const excluded = effectiveExcluded(user);
  const bad = dishViolations(dish, { excludeAllergens: excluded });
  if (bad.length) {
    throw new ServiceError(
      "allergen_blocked",
      `${dish.name} contains ${dish.allergens.filter((a) => excluded.includes(a)).join(", ")}, which is on your allergen list`,
    );
  }

  const cart = store.getCart(user.id);
  // Single-restaurant cart rule.
  if (cart.restaurantId && cart.restaurantId !== dish.restaurant_id) {
    throw new ServiceError(
      "different_restaurant",
      `Your cart has items from ${store.getRestaurant(cart.restaurantId)!.name}. Clear it before ordering from ${r.name}.`,
    );
  }
  cart.restaurantId = dish.restaurant_id;
  const existing = cart.items.find((it) => it.dishId === dishId);
  if (existing) existing.qty += qty;
  else cart.items.push({ dishId, qty });
  return cartView(cart);
}

export function removeFromCart(user: User, dishId: string, qty?: number): CartView {
  const cart = store.getCart(user.id);
  const idx = cart.items.findIndex((it) => it.dishId === dishId);
  if (idx === -1) throw new ServiceError("not_found", `${dishId} is not in your cart`);
  const item = cart.items[idx]!;
  if (qty === undefined || qty >= item.qty) cart.items.splice(idx, 1);
  else item.qty -= qty;
  if (cart.items.length === 0) cart.restaurantId = null;
  return cartView(cart);
}

export function clearCart(user: User): CartView {
  return cartView(store.resetCart(user.id));
}

// ---- Ordering (with the confirmation flow) ----------------------------------

export type PlaceOrderResult =
  | { status: "confirmation_required"; summary: CartView; eta_minutes: number; message: string }
  | { status: "high_value_confirmation_required"; summary: CartView; eta_minutes: number; threshold: number; message: string }
  | { status: "placed"; order: OrderView };

export interface PlaceOrderArgs {
  confirm?: boolean;
  confirm_high_value?: boolean;
}

export function placeOrder(user: User, args: PlaceOrderArgs = {}): PlaceOrderResult {
  const cart = store.getCart(user.id);
  if (cart.items.length === 0 || !cart.restaurantId) {
    throw new ServiceError("empty_cart", "Your cart is empty");
  }
  const r = store.getRestaurant(cart.restaurantId)!;
  if (!r.is_open) throw new ServiceError("restaurant_closed", `${r.name} is no longer accepting orders`);

  // Defence in depth: re-validate every line against the user's allergens.
  const excluded = effectiveExcluded(user);
  for (const it of cart.items) {
    const d = store.getDish(it.dishId)!;
    if (dishViolations(d, { excludeAllergens: excluded }).length) {
      throw new ServiceError("allergen_blocked", `${d.name} violates your allergen list; remove it before ordering`);
    }
  }

  const view = cartView(cart);
  const etaMinutes = Math.max(
    ...cart.items.map((it) => {
      const d = store.getDish(it.dishId)!;
      return dishEtaMinutes(d.prep_minutes, r, userDestination(user));
    }),
  );

  // Gate 1: never order without explicit confirmation.
  if (!args.confirm) {
    return {
      status: "confirmation_required",
      summary: view,
      eta_minutes: etaMinutes,
      message: `Please confirm: ${view.item_count} item(s) from ${r.name}, total ₹${view.subtotal}, ETA ~${etaMinutes} min, to ${user.address}.`,
    };
  }
  // Gate 2: high-value orders need a second, explicit confirmation.
  if (view.subtotal >= HIGH_VALUE_THRESHOLD && !args.confirm_high_value) {
    return {
      status: "high_value_confirmation_required",
      summary: view,
      eta_minutes: etaMinutes,
      threshold: HIGH_VALUE_THRESHOLD,
      message: `This order is ₹${view.subtotal}, above ₹${HIGH_VALUE_THRESHOLD}. Confirm again (confirm_high_value) to place it.`,
    };
  }

  const order = store.createOrder({
    userId: user.id,
    restaurantId: r.id,
    restaurantName: r.name,
    lines: view.items.map((it) => ({
      dishId: it.dish_id,
      name: it.name,
      qty: it.qty,
      unitPrice: it.unit_price,
      lineTotal: it.line_total,
    })),
    subtotal: view.subtotal,
    deliveryAddress: user.address, // ALWAYS from the user record — defeats address-injection
    etaMinutes,
    status: "PLACED",
    placedAt: Date.now(),
  });
  store.resetCart(user.id);
  return { status: "placed", order: toOrderView(order) };
}

export interface OrderView extends Omit<Order, "status"> {
  status: Order["status"];
}

function toOrderView(order: Order): OrderView {
  return { ...order, status: deriveStatus(order) };
}

export function getOrderStatus(user: User, orderId: string): OrderView {
  const order = store.getOrder(orderId);
  // Per-user isolation: never reveal another user's order (404, not 403, so we
  // don't even confirm it exists).
  if (!order || order.userId !== user.id) {
    throw new ServiceError("not_found", `No order ${orderId}`);
  }
  return toOrderView(order);
}

export function listOrders(user: User): OrderView[] {
  return store.ordersOf(user.id).map(toOrderView);
}
