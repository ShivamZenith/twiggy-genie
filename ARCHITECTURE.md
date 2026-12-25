# Twiggy Genie: System Architecture

## 1. Overview

Twiggy Genie is a food-ordering application built around a shared commerce implementation.

It provides three main interfaces:

1. A commerce REST API.
2. A remote MCP server using Streamable HTTP.
3. A browser-based conversational Genie application.

The JavaScript runtime is started by `src/server.js`.

## 2. System architecture

```mermaid
flowchart TD
    A[External MCP Client]
    B[Genie Web Application]

    A -->|Bearer token and Streamable HTTP| C[MCP Endpoint /mcp]
    B -->|REST API and SSE| D[HTTP Server]

    C --> D

    subgraph Backend
        D --> E[Authentication]
        D --> F[Commerce API]
        D --> G[Genie Agent]

        C --> H[MCP Tool Dispatcher]
        G --> H
        H --> F

        F --> I[Commerce Logic]
        I --> J[(SQLite Database)]
        I --> K[Restaurant and Dish Dataset]
    end
```

The MCP server and Genie application share commerce operations through the same tool dispatcher.

The Genie agent currently calls the shared tool dispatcher in-process. It does not make a remote network call to its own MCP endpoint.

External MCP clients connect through `/mcp`.

## 3. Main components

### HTTP server: `src/server.js`

Responsibilities:
- HTTP routing.
- REST API endpoints.
- User authentication.
- MCP request routing.
- Server-Sent Events for Genie chat.
- Static frontend delivery.
- Health checks.

### Authentication: `src/auth.js`

Responsibilities:
- User creation.
- Password hashing.
- JWT issuance.
- Bearer-token authentication.
- Evaluation-token generation.
- Demo-account registration.

The application uses signed JWT tokens and validates the authenticated user before protected operations.

### Database: `src/db.js`

SQLite provides persistent storage for application state.

The database path can be configured through `DB_PATH`.

The Render deployment configuration mounts persistent storage under `/var/data`.

### Commerce logic: `src/commerce.js`

Responsibilities:
- Restaurant search.
- Menu retrieval.
- Cart operations.
- Order previews.
- Order placement.
- Order tracking.
- Order cancellation.
- Profile updates.
- Dietary and allergen checks.

Both REST routes and MCP tools use the shared commerce implementation.

### MCP toolkit: `src/toolkit.js`

Defines the eight MCP tools and dispatches their operations.

### MCP server: `src/mcp.js`

Responsibilities:
- Streamable HTTP communication.
- Bearer authentication.
- MCP protocol handling.
- Tool discovery.
- Tool invocation.
- Origin validation.
- Compatibility with supported protocol versions.

### Genie agent: `src/agent.js`

Responsibilities:
- Interpret user requests.
- Manage conversational interactions.
- Invoke commerce tools.
- Stream responses.
- Return recommendations and order-related information.

The application supports a local deterministic intent router and an optional OpenAI integration.

### Cart editing: `src/agent-actions.js`

Supports conversational cart changes, including:
- Updating a specific cart line quantity.
- Finding safer, less-spicy replacements.
- Asking clarification when the intended cart item is ambiguous.

## 4. MCP tools

The MCP server exposes these eight tools:

| Tool | Responsibility |
|---|---|
| `search_restaurants` | Discover restaurants |
| `get_menu` | Retrieve restaurant dishes |
| `add_to_cart` | Add dishes to the cart |
| `view_cart` | Read the current cart |
| `preview_order` | Generate an order preview |
| `place_order` | Place a confirmed order |
| `track_order` | Retrieve order status |
| `cancel_order` | Cancel an eligible order |

Every tool invocation operates within the authenticated user's context.

## 5. Authentication and user isolation

The application supports:
- User registration.
- User login.
- Evaluation-token generation.
- JWT bearer authentication.
- Protected REST operations.
- Per-user MCP requests.

Protected requests require:

```http
Authorization: Bearer YOUR_TOKEN
```

The authenticated user ID is used to scope commerce operations.

Password hashing and JWT verification are implemented in `src/auth.js`.

The MCP request handler authenticates incoming requests before allowing tool execution.

This is a JWT-based bearer authentication implementation, not a complete OAuth 2.1 authorization-code and PKCE consent flow.

## 6. Commerce data

The application includes:

- 120 restaurants.
- 3,000 dishes.
- 40 sample evaluation intents.

Restaurant and dish data are loaded by the application from its dataset implementation.

SQLite is used for persistent application state.

The main domain concepts are:

```mermaid
erDiagram
    USER ||--o{ CART_ITEM : owns
    USER ||--o{ ORDER : places
    RESTAURANT ||--o{ DISH : serves
    CART ||--o{ CART_ITEM : contains
    ORDER ||--o{ ORDER_ITEM : contains
```

The main entities are:

- User and profile.
- Restaurant.
- Dish.
- Cart and cart item.
- Order and order item.

The dataset uses stable restaurant and dish identifiers.

## 7. Safety and business rules

Safety checks are enforced in the backend.

### Dietary restrictions

The application checks dish compatibility with the user's dietary profile.

Supported dietary preferences include:
- Vegetarian.
- Jain.
- Eggetarian.
- Non-vegetarian.

### Allergen protection

Declared allergens are checked during discovery and cart operations.

Unsafe dishes must not be accepted into the cart.

### Restaurant availability

Restaurant availability and city constraints are checked during restaurant discovery and commerce operations.

### Order confirmation

The normal checkout process requires an order preview and a valid confirmation identifier.

The confirmation is associated with the relevant cart and user context.

Cart changes invalidate an existing preview.

### High-value orders

Orders above ₹2,000 require an additional confirmation.

### Prompt-injection protection

Restaurant descriptions are treated as untrusted content.

Untrusted descriptions must not be allowed to override the user's preferences, delivery details or checkout confirmation requirements.

## 8. Genie request flow

```mermaid
sequenceDiagram
    participant U as User
    participant G as Genie
    participant A as Agent
    participant T as Tool Dispatcher
    participant C as Commerce
    participant DB as SQLite

    U->>G: Food ordering request
    G->>A: Chat request
    A->>T: Execute commerce tool
    T->>C: Commerce operation
    C->>DB: Read or update state
    DB-->>C: Result
    C-->>T: Commerce result
    T-->>A: Tool result
    A-->>G: Streaming response
    G-->>U: Recommendation and cart update
```

The frontend communicates with `POST /api/chat`.

The server streams events using Server-Sent Events.

Relevant event types include:
- `token`
- `tool_call`
- `tool_result`
- `profile_updated`
- `warning`
- `done`
- `error`

## 9. Order lifecycle

```mermaid
flowchart TD
    A[User requests food]
    B[Search restaurants and dishes]
    C[Add dishes to cart]
    D[Preview order]
    E{Valid confirmation?}
    F{Order above ₹2,000?}
    G[Request additional confirmation]
    H[Place order]
    I[Track or cancel order]

    A --> B
    B --> C
    C --> D
    D --> E
    E -->|No| D
    E -->|Yes| F
    F -->|Yes| G
    G --> H
    F -->|No| H
    H --> I
```

Order placement is separated from recommendations and cart updates. The backend enforces confirmation requirements.

## 10. Evaluation and verification

The project uses multiple verification layers.

### HTTP Genie evaluation

Command:

```bash
node scripts/eval.js
```

This launches an isolated test server and uses the actual `/api/chat` HTTP endpoint.

Recorded results:

| Metric | Result |
|---|---:|
| Intents | 40 |
| Checks passed | 74/74 |
| Check pass rate | 100% |
| Task success rate | 100% |
| Constraint violations | 0 |
| Tool calls | 41 |
| Average tool calls | 1.02 |
| Average local HTTP latency | 7 ms |

The test disables the OpenAI provider and uses the local deterministic intent router.

### Server-side guardrail evaluation

Command:

```bash
npm run eval
```

Recorded result:
- 40 sample intents.
- 109 checks passed.
- 0 failed checks.

This is a separate deterministic evaluation from the HTTP-based Genie test.

### Integration smoke test

Command:

```bash
node scripts/smoke-test.js
```

Verified areas include:
- REST authentication.
- MCP discovery and tool listing.
- Legacy MCP protocol compatibility.
- Origin validation.
- Safe cart operations.
- Order preview and placement.
- Order tracking.
- Allergen blocking.
- Streaming Genie chat.

### Regression tests

Commands:

```bash
npm run typecheck
npm run check
npm test
```

Recorded result: 17/17 automated tests passed.

These tests measure the implemented scenarios and do not constitute exhaustive security verification.

## 11. Deployment architecture

The application is packaged with Docker.

Relevant files:
- `Dockerfile`
- `render.yaml`

The Render configuration:
- Uses Docker runtime.
- Starts the JavaScript server.
- Exposes the configured application port.
- Uses a generated JWT secret.
- Mounts persistent storage at `/var/data`.
- Uses `/health` as its health-check endpoint.

The production deployment and public MCP endpoint must be verified before adding live URLs to the project README.

## 12. Repository layout

```text
twiggy-genie/
├── data/
│   └── intents.json
├── public/
│   ├── index.html
│   ├── app.js
│   └── styles.css
├── scripts/
│   ├── eval.js
│   └── smoke-test.js
├── src/
│   ├── server.js
│   ├── auth.js
│   ├── db.js
│   ├── commerce.js
│   ├── toolkit.js
│   ├── mcp.js
│   ├── agent.js
│   ├── agent-actions.js
│   └── data.js
├── evals/
│   └── run.ts
├── Dockerfile
├── render.yaml
├── package.json
├── README.md
└── ARCHITECTURE.md
```

## 13. Design trade-offs

### Shared commerce implementation

REST endpoints, MCP tools and Genie actions share commerce logic. This reduces duplicated business rules and makes backend enforcement consistent.

### SQLite

SQLite avoids the need for a separate database service and supports persistent state through a mounted disk.

### In-process Genie tool execution

The Genie uses the shared tool dispatcher directly rather than calling its own MCP endpoint over HTTP. External MCP clients use the actual remote MCP server.

### Local intent router

The deterministic local router makes development and evaluation reproducible without requiring an external model API. OpenAI integration is optional.

### JWT bearer authentication

JWT provides user authentication for the current application. A full OAuth 2.1 authorization flow is outside the current implementation scope.

---

**Repository:** https://github.com/ShivamZenith/twiggy-genie
