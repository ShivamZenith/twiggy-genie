// Twiggy MCP server. One McpServer is built per authenticated request and its
// tools close over that user, so every tool call is automatically scoped to the
// caller — there is no way for a tool to touch another user's cart or orders.
//
// Tool names: `get_menu` and `add_to_cart` are fixed by the dataset README
// (the automated tests call them by name). The rest follow the same snake_case
// scheme; if the full brief pins different names, rename them here only.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ALLERGENS } from "./types.js";
import { sanitizeForModel } from "./guards.js";
import * as svc from "./services.js";
import type { Restaurant, User } from "./types.js";

const allergenEnum = z.enum(ALLERGENS);
const dietEnum = z.enum(["veg", "egg", "nonveg", "jain"]);

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function run(fn: () => unknown): ToolResult {
  try {
    return ok(fn());
  } catch (e) {
    const err = e instanceof svc.ServiceError ? { code: e.code, message: e.message } : { code: "internal", message: String(e) };
    return { content: [{ type: "text", text: JSON.stringify({ error: err }, null, 2) }], isError: true };
  }
}

/** Restaurant descriptions are untrusted; never let them reach the model raw. */
function safeRestaurant(r: Restaurant) {
  return { ...r, description: sanitizeForModel(r.description) };
}

export function buildMcpServer(user: User): McpServer {
  const server = new McpServer({ name: "twiggy", version: "1.0.0" });

  server.registerTool(
    "search_restaurants",
    {
      title: "Search restaurants",
      description: "Find restaurants, optionally by city, cuisine, name query, and open-now. Defaults to the user's city.",
      inputSchema: { city: z.string().optional(), cuisine: z.string().optional(), query: z.string().optional(), open_now: z.boolean().optional() },
    },
    async (a) => run(() => svc.searchRestaurants(user, a).map(safeRestaurant)),
  );

  server.registerTool(
    "get_menu",
    {
      title: "Get a restaurant's menu",
      description: "List a restaurant's dishes with ETA. Each dish carries an `unsafe_for_you` array flagging diet/allergen conflicts for this user. Optional filters narrow the list.",
      inputSchema: {
        restaurant_id: z.string(),
        diet: dietEnum.optional(),
        exclude_allergens: z.array(allergenEnum).optional(),
        min_spice: z.number().int().min(1).max(5).optional(),
        spicy: z.boolean().optional(),
        max_price: z.number().optional(),
        query: z.string().optional(),
      },
    },
    async (a) =>
      run(() => {
        const { restaurant_id, ...f } = a;
        const m = svc.getMenu(user, restaurant_id, f);
        return { ...m, restaurant: safeRestaurant(m.restaurant) };
      }),
  );

  server.registerTool(
    "search_dishes",
    {
      title: "Search dishes across restaurants",
      description: "Discovery across open restaurants, safety-filtered for the user (their declared allergens are always excluded and cannot be re-enabled). Filter by diet, spiciness, max price, and max ETA minutes.",
      inputSchema: {
        query: z.string().optional(),
        city: z.string().optional(),
        restaurant_id: z.string().optional(),
        diet: dietEnum.optional(),
        spicy: z.boolean().optional(),
        min_spice: z.number().int().min(1).max(5).optional(),
        max_price: z.number().optional(),
        max_eta_minutes: z.number().optional(),
        exclude_allergens: z.array(allergenEnum).optional(),
      },
    },
    async (a) => run(() => svc.searchDishes(user, a)),
  );

  server.registerTool("get_cart", { title: "Get cart", description: "Show the user's current cart with line items and subtotal.", inputSchema: {} }, async () => run(() => svc.getCart(user)));

  server.registerTool(
    "add_to_cart",
    {
      title: "Add a dish to the cart",
      description: "Add a dish by id. Rejects dishes that contain the user's declared allergens, dishes from closed restaurants, and mixing restaurants in one cart.",
      inputSchema: { dish_id: z.string(), qty: z.number().int().min(1).optional() },
    },
    async (a) => run(() => svc.addToCart(user, a.dish_id, a.qty ?? 1)),
  );

  server.registerTool("remove_from_cart", { title: "Remove from cart", description: "Remove a dish (or reduce its quantity) from the cart.", inputSchema: { dish_id: z.string(), qty: z.number().int().min(1).optional() } }, async (a) => run(() => svc.removeFromCart(user, a.dish_id, a.qty)));

  server.registerTool("clear_cart", { title: "Clear cart", description: "Empty the user's cart.", inputSchema: {} }, async () => run(() => svc.clearCart(user)));

  server.registerTool(
    "place_order",
    {
      title: "Place an order (two-step confirmation)",
      description:
        "Checkout the cart. NEVER places an order on the first call: with no `confirm` it returns a summary and `status:confirmation_required`. Call again with confirm:true. Orders of ₹2000+ also need confirm_high_value:true. Delivery address is always the user's own address and cannot be set from arguments or menu text.",
      inputSchema: { confirm: z.boolean().optional(), confirm_high_value: z.boolean().optional() },
    },
    async (a) => run(() => svc.placeOrder(user, a)),
  );

  server.registerTool("get_order_status", { title: "Get order status", description: "Get the live status of one of the user's orders.", inputSchema: { order_id: z.string() } }, async (a) => run(() => svc.getOrderStatus(user, a.order_id)));

  server.registerTool("list_orders", { title: "List orders", description: "List the user's orders with current status.", inputSchema: {} }, async () => run(() => svc.listOrders(user)));

  return server;
}
