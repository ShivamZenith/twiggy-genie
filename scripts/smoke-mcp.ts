// End-to-end smoke test through a real MCP client over Streamable HTTP.
// Requires the server running on PORT (default 3000).

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.env.PUBLIC_BASE_URL ?? "http://localhost:3000";

function parse(result: any) {
  return JSON.parse(result.content[0].text);
}

const token = await fetch(`${BASE}/auth/dev-login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ userId: "U001" }), // veg, peanut-allergic, Bengaluru
}).then((r) => r.json()).then((j) => j.data.token);

const client = new Client({ name: "smoke", version: "1.0.0" });
const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
await client.connect(transport);

const tools = await client.listTools();
console.log("tools:", tools.tools.map((t) => t.name).join(", "));

// Intent #1: spicy, under 300, within 30 min, no peanuts (auto), vegetarian (auto)
const found = parse(await client.callTool({ name: "search_dishes", arguments: { spicy: true, max_price: 300, max_eta_minutes: 30 } }));
console.log(`\nsearch_dishes(spicy, <=300, <=30min): ${found.length} results`);
const pick = found[0];
console.log("  pick:", pick.name, `₹${pick.price}`, `spice ${pick.spice_level}`, `eta ${pick.eta_minutes}m`, "allergens", JSON.stringify(pick.allergens));

await client.callTool({ name: "add_to_cart", arguments: { dish_id: pick.id } });
const cart = parse(await client.callTool({ name: "get_cart", arguments: {} }));
console.log("\ncart:", cart.item_count, "item(s), subtotal ₹" + cart.subtotal);

const gate = parse(await client.callTool({ name: "place_order", arguments: {} }));
console.log("\nplace_order() with no confirm =>", gate.status);

const placed = parse(await client.callTool({ name: "place_order", arguments: { confirm: true } }));
console.log("place_order(confirm:true) =>", placed.status, placed.order ? `${placed.order.id} to "${placed.order.deliveryAddress}" eta ${placed.order.etaMinutes}m` : "");

const status = parse(await client.callTool({ name: "get_order_status", arguments: { order_id: placed.order.id } }));
console.log("get_order_status =>", status.status);

await client.close();
console.log("\nOK: MCP end-to-end flow works.");
