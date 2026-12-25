# Twiggy Genie

**Order food from any MCP-capable AI assistant, or through Twiggy's own Genie web app.**

Twiggy Genie is an AI-powered food ordering application built around a commerce API and a remote Model Context Protocol (MCP) server.

It includes:
- 120 restaurants and 3,000 dishes.
- A commerce backend with menus, carts, orders and order-status simulation.
- An authenticated MCP server using Streamable HTTP.
- Eight typed MCP tools.
- A streaming Genie chat interface.
- Server-side dietary, allergen and order-confirmation safeguards.

## Project overview

### 1. Twiggy Commerce API
- Restaurant and menu discovery.
- Dietary and allergen-aware filtering.
- Cart management and quantity updates.
- Order previews, placement, tracking and cancellation.
- Persistent SQLite storage.

### 2. Twiggy MCP server
- Remote Streamable HTTP endpoint: `/mcp`.
- Bearer-token authentication.
- Per-user access to commerce operations.
- Eight MCP tools.
- Order confirmation and high-value order safeguards.

### 3. Genie web application
- Conversational food ordering.
- Streaming assistant responses.
- Visible tool-call events.
- Cart and order preview.
- User preferences for diet, allergies, city and budget.

## Project status

| Requirement | Status |
|---|---|
| 120 restaurants / 3,000 dishes | Complete |
| Restaurant and menu APIs | Complete |
| Cart and order management | Complete |
| Persistent SQLite storage | Complete |
| REST authentication | Complete |
| MCP Streamable HTTP server | Complete |
| Eight required MCP tools | Complete |
| Dietary and allergen safeguards | Complete |
| Order preview and confirmation | Complete |
| Ã¢â€šÂ¹2,000 additional confirmation | Complete |
| Genie streaming chat | Complete |
| HTTP evaluation | 40 intents, 74/74 checks |
| Server-side guardrail evaluation | 109/109 checks |
| MCP smoke test | Passed |
| Public deployment | Pending |

## Technology stack

- JavaScript (ES modules), Node.js
- SQLite using Node.js SQLite support
- Custom HTTP server
- Model Context Protocol SDK dependency
- JWT authentication
- Zod
- HTML, CSS and JavaScript frontend
- Server-Sent Events for streaming chat
- Optional OpenAI API integration

The application runs through `src/server.js`. The TypeScript files and evaluation implementation are separate from the JavaScript runtime, so their checks should be interpreted accordingly.

## MCP tools

The MCP server exposes exactly eight commerce tools:

| Tool | Purpose |
|---|---|
| `search_restaurants` | Find restaurants |
| `get_menu` | Retrieve a restaurant's menu |
| `add_to_cart` | Add dishes to the cart |
| `view_cart` | View current cart |
| `preview_order` | Preview an order before checkout |
| `place_order` | Place an order with confirmation |
| `track_order` | Track an existing order |
| `cancel_order` | Cancel an eligible order |

All tool calls are authenticated and scoped to the requesting user.

## Safety and order confirmation

Safety is enforced by the backend rather than relying only on the AI assistant.

- Declared allergens are checked during food discovery and cart operations.
- Dietary restrictions are checked before adding dishes.
- Restaurant availability and city constraints are enforced.
- Order previews are required before normal checkout.
- A current confirmation ID is required for order placement.
- Orders above Ã¢â€šÂ¹2,000 require additional confirmation.
- Restaurant descriptions are treated as untrusted data.
- Cart changes invalidate an earlier order preview.

## Local setup

Requirements:
- Node.js 22 recommended.
- npm.

Clone the repository:

```bash
git clone https://github.com/ShivamZenith/twiggy-genie.git
cd twiggy-genie
npm install
```

Create your environment file:

```bash
cp .env.example .env
```

On Windows PowerShell, use:

```powershell
Copy-Item .env.example .env
```

Set a secure `JWT_SECRET` in `.env`.

Start the application:

```bash
npm start
```

Development mode:

```bash
npm run dev
```

The default server port is `8787`, unless overridden by `PORT`.

Open:

```text
http://localhost:8787
```

Health endpoint:

```text
http://localhost:8787/health
```

## Environment variables

| Variable | Purpose |
|---|---|
| `PORT` | HTTP server port |
| `JWT_SECRET` | JWT signing secret |
| `DB_PATH` | SQLite database location |
| `PUBLIC_BASE_URL` | Public application URL |
| `OPENAI_API_KEY` | Optional AI provider integration |
| `CORS_ORIGINS` | Optional allowed browser origins |

See `.env.example` for the starter configuration.

## Authentication

Registration:

`POST /api/auth/register`

Login:

`POST /api/auth/login`

Evaluation token:

`POST /api/eval/token`

Protected endpoints use:

```http
Authorization: Bearer YOUR_TOKEN
```

Demo accounts are registered by the application:

| Email | Password | Diet | City |
|---|---|---|---|
| veg@twiggy.dev | TwiggyVeg#2026 | Veg | Bengaluru |
| jain@twiggy.dev | TwiggyJain#2026 | Jain | Mumbai |
| nonveg@twiggy.dev | TwiggyNonveg#2026 | Non-veg | Chennai |

Use these only for local demonstration and testing. Do not use demo credentials for production.

## REST API

The main API endpoints include:

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/health` | Service health and dataset counts |
| POST | `/api/eval/token` | Create evaluation user/token |
| POST | `/api/auth/register` | Register a user |
| POST | `/api/auth/login` | Log in |
| GET | `/api/me` | Get current user and profile |
| PATCH | `/api/me` | Update profile |
| GET | `/api/restaurants` | Search restaurants |
| GET | `/api/restaurants/:id/menu` | Retrieve menu |
| GET | `/api/cart` | View cart |
| POST | `/api/cart/items` | Add to cart |
| PATCH | `/api/cart/items/:dishId` | Update cart quantity |
| DELETE | `/api/cart` | Clear cart |
| GET | `/api/orders` | List orders |
| POST | `/api/orders/preview` | Preview order |
| POST | `/api/orders` | Place order |
| GET | `/api/orders/:id` | Track order |
| POST | `/api/orders/:id/cancel` | Cancel order |
| GET | `/api/tools` | List available tools |
| POST | `/api/tools/:name` | Execute a commerce tool |
| POST | `/api/chat` | Stream Genie responses |
| GET | `/api/mcp-info` | Get MCP connection details |

Protected API routes require a bearer token.

## Connect an MCP client

MCP endpoint:

```text
http://localhost:8787/mcp
```

Transport: Streamable HTTP.

Authentication header:

```http
Authorization: Bearer YOUR_TOKEN
```

Example MCP client configuration:

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:8787/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

For a deployed application, replace the local URL with the deployed domain.

## Testing

Run the complete regression checks:

```bash
npm run typecheck
npm run check
npm test
npm run eval
```

Run the HTTP-based Genie evaluation:

```bash
node scripts/eval.js
```

Run the MCP and REST integration smoke test:

```bash
node scripts/smoke-test.js
```

### Recorded evaluation results

**HTTP Genie evaluation**

| Metric | Result |
|---|---:|
| Sample intents | 40 |
| Checks passed | 74/74 |
| Check pass rate | 100% |
| Task success rate | 100% |
| Detected constraint violations | 0 |
| Total tool calls | 41 |
| Average tool calls | 1.02 |
| Average local HTTP latency | 3 ms |
| External model API cost | $0 (local router) |

The HTTP evaluation uses the local deterministic intent router with the OpenAI provider disabled. The latency result is from local testing, not a production deployment.

Detailed results are generated in `eval-report.json`.

**Server-side guardrail evaluation**

- 40 intents.
- 109 checks passed.
- 0 failed checks.

**Automated integration tests**

- 17/17 tests passed.
- MCP smoke test passed, including authentication, discovery, compatibility, origin validation, cart, order confirmation, allergen blocking and streaming chat.

These results represent the current automated test coverage, not a guarantee of safety for every possible user interaction.

## Deployment

The repository includes a `Dockerfile` and `render.yaml` for Render deployment.

The application is configured to:
- Run the JavaScript HTTP server.
- Use a generated JWT secret.
- Store SQLite data under `/var/data`.
- Use a persistent disk.

Deployment is not yet confirmed. Add the actual public application URL and MCP endpoint here after successful deployment.

## Repository structure

```text
twiggy-genie/
Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ data/
Ã¢â€â€š   Ã¢â€â€Ã¢â€â‚¬Ã¢â€â‚¬ intents.json
Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ public/
Ã¢â€â€š   Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ index.html
Ã¢â€â€š   Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ app.js
Ã¢â€â€š   Ã¢â€â€Ã¢â€â‚¬Ã¢â€â‚¬ styles.css
Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ scripts/
Ã¢â€â€š   Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ eval.js
Ã¢â€â€š   Ã¢â€â€Ã¢â€â‚¬Ã¢â€â‚¬ smoke-test.js
Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ src/
Ã¢â€â€š   Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ server.js
Ã¢â€â€š   Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ auth.js
Ã¢â€â€š   Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ db.js
Ã¢â€â€š   Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ commerce.js
Ã¢â€â€š   Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ toolkit.js
Ã¢â€â€š   Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ mcp.js
Ã¢â€â€š   Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ agent.js
Ã¢â€â€š   Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ agent-actions.js
Ã¢â€â€š   Ã¢â€â€Ã¢â€â‚¬Ã¢â€â‚¬ data.js
Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ evals/
Ã¢â€â€š   Ã¢â€â€Ã¢â€â‚¬Ã¢â€â‚¬ run.ts
Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ Dockerfile
Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ render.yaml
Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ package.json
Ã¢â€Å“Ã¢â€â‚¬Ã¢â€â‚¬ README.md
Ã¢â€â€Ã¢â€â‚¬Ã¢â€â‚¬ ARCHITECTURE.md
```

## AI usage and development notes

- AI assistance: ChatGPT was used for implementation guidance, debugging, documentation and test preparation.
- AI-assisted work: Code suggestions, debugging support, documentation drafts, test improvements and architecture review.
- Developer verification: The application was manually run and tested. TypeScript checks, JavaScript syntax checks, 17 automated tests, MCP/REST smoke tests and 40 HTTP evaluation intents were executed.
- Understanding and verification: The developer reviewed the project structure, API routes, authentication flow, MCP tool definitions, cart and checkout logic, confirmation safeguards and evaluation results.
- AI provider during evaluation: Disabled. The recorded HTTP evaluation used the local deterministic intent router.
---

**Repository:** https://github.com/ShivamZenith/twiggy-genie
