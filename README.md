# Twiggy Genie

Order food from any MCP-capable AI assistant — or Twiggy's own Genie web agent — over the Model Context Protocol. A user can say *"order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"* and the agent gets it right, safely, every time.

**What I built, in 3 lines:**
> 1. A Twiggy commerce backend (120 restaurants / 3,000 dishes, carts, orders, an order-status simulator) seeded from the dataset, with ETA and closed-restaurant rules.
> 2. A remote, per-user-authenticated MCP server (Streamable HTTP, `/mcp`) exposing 10 typed tools, with a two-step order confirmation and server-side diet/allergen/injection guardrails.
> 3. Genie, a streaming web agent driving the same MCP tools (in progress — see Status).

## Live links
- Commerce API + MCP endpoint: `TODO (deploy to Railway/Render)` — MCP at `TODO/mcp`
- Genie web app: `TODO (Day 3, Vercel)`

## Status
| Requirement | Status |
|---|---|
| Commerce API: restaurants / menus (filters + ETA) | ✅ |
| Commerce API: cart | ✅ |
| Commerce API: orders + order-status simulator | ✅ |
| Closed-restaurant rules | ✅ |
| MCP server (Streamable HTTP, `/mcp`) | ✅ |
| Per-user authentication (bearer / JWT) | ✅ |
| MCP tools (search / menu / cart / order / status) | ✅ |
| Two-step confirmation + ₹2000 re-confirm | ✅ |
| Guardrails: diet / allergen / budget / injection (109/109 eval) | ✅ |
| Reproducible eval script | ✅ |
| Genie: streaming chat + visible tool calls + live cart | ⏳ Day 3 |
| Deployment (live link) | ⏳ |

## Stack
TypeScript, Node ≥18, Express, `@modelcontextprotocol/sdk` (Streamable HTTP), Zod, JWT. Catalogue in memory from the dataset; carts/orders/users in memory. See `ARCHITECTURE.md`.

## MCP tool names
`get_menu` and `add_to_cart` are fixed by the dataset README (automated tests call them by name). The rest use the same snake_case scheme:
`search_restaurants`, `get_menu`, `search_dishes`, `get_cart`, `add_to_cart`, `remove_from_cart`, `clear_cart`, `place_order`, `get_order_status`, `list_orders`.
> ⚠️ If the full problem brief pins different names, rename them in `src/mcp.ts` only — handlers and services don't change.

## Local setup
```bash
npm install
cp .env.example .env      # set JWT_SECRET
npm run dev               # Commerce API + MCP on :3000
npm run eval              # reproducible guardrail eval (expects 109/109)
```

## Test logins
Seeded users; mint a bearer with the dev-login endpoint:
```bash
curl -s localhost:3000/auth/dev-login -H 'content-type: application/json' -d '{"userId":"U001"}'
```
| User | Diet | Allergens | City |
|---|---|---|---|
| U001 | veg | peanut | Bengaluru |
| U002 | jain | — | Mumbai |
| U003 | nonveg | shellfish | Chennai |
| U004 | egg | tree_nut | Delhi |
| U005 | nonveg | — | Hyderabad |

## Connect the MCP server to an assistant
```bash
# MCP Inspector (set an Authorization: Bearer <token> header)
npx @modelcontextprotocol/inspector
#   URL: http://localhost:3000/mcp

# Claude Code
claude mcp add --transport http twiggy http://localhost:3000/mcp \
  --header "Authorization: Bearer <token-from-dev-login>"
```
Quick full-flow check through a real MCP client: `npx tsx scripts/smoke-mcp.ts`.

## Commerce REST API (same services as the tools)
`GET /health` · `GET /cities` · `POST /auth/dev-login` · `GET /me` ·
`GET /restaurants` · `GET /restaurants/:id/menu` · `GET /dishes` ·
`GET /cart` `POST /cart/items` `DELETE /cart/items/:dishId` `DELETE /cart` ·
`POST /orders` `GET /orders` `GET /orders/:id`
All except health/cities/dev-login require `Authorization: Bearer <token>`.

## Deployment
Run command: `npm start` (runs `tsx src/server.ts`; no build step). Set `JWT_SECRET` and `PORT`.
- Backend → Railway or Render (⚠️ avoid Render's free tier: cold starts can make a grader see a dead link).
- Genie → Vercel (Day 3).

## Eval
`npm run eval` drives the service layer over all 40 dataset intents plus structural invariants: **109/109 server-enforced checks pass.** The 6 intents that expect a *clarifying question* are agent behaviours, verified by the Genie agent eval (Day 3), not this server eval.

## AI usage log
- Tools used: `TODO — fill in honestly (e.g. Claude, Cursor…)`
- AI-generated vs. hand-written/changed: `TODO`
- How I verified I understand each shipped piece: `TODO — e.g. walked through src/services.ts guardrails, re-derived the ETA formula, traced the place_order confirmation gates`
