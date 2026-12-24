// In-memory store. The catalogue is loaded read-only from the dataset at boot;
// carts, orders and users are mutable runtime state. Deliberate trade-off:
// no external DB to provision or keep warm (see ARCHITECTURE.md §5). Swapping
// this module for a Postgres-backed repository is the documented upgrade path.

import { readFileSync } from "node:fs";
import { buildCityCentroids, type LatLng } from "./eta.js";
import type {
  Cart,
  Dish,
  Order,
  OrderStatus,
  Restaurant,
  User,
} from "./types.js";

function loadJson<T>(relPath: string): T {
  const url = new URL(relPath, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as T;
}

const restaurants = loadJson<Restaurant[]>("../data/restaurants.json");
const dishes = loadJson<Dish[]>("../data/dishes.json");

const restaurantById = new Map(restaurants.map((r) => [r.id, r]));
const dishById = new Map(dishes.map((d) => [d.id, d]));
const dishesByRestaurant = new Map<string, Dish[]>();
for (const d of dishes) {
  const arr = dishesByRestaurant.get(d.restaurant_id) ?? [];
  arr.push(d);
  dishesByRestaurant.set(d.restaurant_id, arr);
}
const cityCentroids = buildCityCentroids(restaurants);
const cities = [...new Set(restaurants.map((r) => r.city))].sort();

// --- Seeded test users (used for test logins + the dev-login endpoint) --------
// Diets/allergens/cities chosen to exercise the intent traps.
const users: User[] = [
  { id: "U001", name: "Aarav",  city: "Bengaluru", diet: "veg",    allergens: ["peanut"],    address: "12 MG Road, Bengaluru" },
  { id: "U002", name: "Diya",   city: "Mumbai",    diet: "jain",   allergens: [],            address: "4 Linking Road, Mumbai" },
  { id: "U003", name: "Rohan",  city: "Chennai",   diet: "nonveg", allergens: ["shellfish"], address: "9 Anna Salai, Chennai" },
  { id: "U004", name: "Meera",  city: "Delhi",     diet: "egg",    allergens: ["tree_nut"],  address: "22 CP, New Delhi" },
  { id: "U005", name: "Karthik",city: "Hyderabad", diet: "nonveg", allergens: [],            address: "7 Banjara Hills, Hyderabad" },
];
const userById = new Map(users.map((u) => [u.id, u]));

// --- Mutable runtime state ----------------------------------------------------
const carts = new Map<string, Cart>();
const orders = new Map<string, Order>();
let orderSeq = 0;

function emptyCart(userId: string): Cart {
  return { userId, restaurantId: null, items: [] };
}

export const store = {
  // catalogue
  restaurants,
  dishes,
  cities,
  cityCentroid(city: string): LatLng | undefined {
    return cityCentroids[city];
  },
  getRestaurant(id: string): Restaurant | undefined {
    return restaurantById.get(id);
  },
  getDish(id: string): Dish | undefined {
    return dishById.get(id);
  },
  menuOf(restaurantId: string): Dish[] {
    return dishesByRestaurant.get(restaurantId) ?? [];
  },

  // users
  getUser(id: string): User | undefined {
    return userById.get(id);
  },
  listUsers(): User[] {
    return users;
  },

  // carts
  getCart(userId: string): Cart {
    let c = carts.get(userId);
    if (!c) {
      c = emptyCart(userId);
      carts.set(userId, c);
    }
    return c;
  },
  resetCart(userId: string): Cart {
    const c = emptyCart(userId);
    carts.set(userId, c);
    return c;
  },

  // orders
  createOrder(o: Omit<Order, "id">): Order {
    orderSeq += 1;
    const id = `O${String(orderSeq).padStart(6, "0")}`;
    const order: Order = { ...o, id };
    orders.set(id, order);
    return order;
  },
  getOrder(id: string): Order | undefined {
    return orders.get(id);
  },
  ordersOf(userId: string): Order[] {
    return [...orders.values()].filter((o) => o.userId === userId);
  },
};

/**
 * Order-status simulator. Status is DERIVED from wall-clock time since the
 * order was placed, scaled to its ETA — so it advances on its own with no
 * background job and is deterministic given placedAt + etaMinutes.
 */
export function deriveStatus(order: Order, now: number = Date.now()): OrderStatus {
  const elapsedMin = (now - order.placedAt) / 60000;
  const eta = Math.max(order.etaMinutes, 10);
  if (elapsedMin < 1) return "PLACED";
  if (elapsedMin < 2) return "CONFIRMED";
  if (elapsedMin < eta * 0.4) return "PREPARING";
  if (elapsedMin < eta) return "OUT_FOR_DELIVERY";
  return "DELIVERED";
}
