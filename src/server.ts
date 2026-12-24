// Entry point. One Express app serves both the Commerce REST API and the MCP
// endpoint at POST /mcp (Streamable HTTP, stateless, authenticated per request).

import cors from "cors";
import express, { type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildApiRouter } from "./api.js";
import { userFromAuthHeader } from "./auth.js";
import { buildMcpServer } from "./mcp.js";
import { store } from "./store.js";

const app = express();
app.use(cors());
app.use(express.json());

// --- MCP endpoint (Streamable HTTP) ------------------------------------------
app.post("/mcp", async (req: Request, res: Response) => {
  const user = userFromAuthHeader(req.header("authorization"));
  if (!user) {
    res.status(401).set("WWW-Authenticate", 'Bearer error="invalid_token", error_description="per-user bearer token required"').json({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Authentication required" },
      id: null,
    });
    return;
  }

  // Stateless: a fresh server + transport per request, bound to this user.
  const server = buildMcpServer(user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

// Stateless mode exposes no GET stream / DELETE session.
const methodNotAllowed = (_req: Request, res: Response) =>
  res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
app.get("/mcp", methodNotAllowed);
app.delete("/mcp", methodNotAllowed);

// --- Commerce REST API -------------------------------------------------------
app.use("/", buildApiRouter());

const PORT = Number(process.env.PORT ?? 3000);
app.listen(PORT, () => {
  console.log(`Twiggy backend on :${PORT}`);
  console.log(`  REST   http://localhost:${PORT}/health`);
  console.log(`  MCP    http://localhost:${PORT}/mcp  (Bearer token required)`);
  console.log(`  Seeded test users: ${store.listUsers().map((u) => `${u.id}(${u.diet})`).join(", ")}`);
  console.log(`  Get a token:  POST /auth/dev-login { "userId": "U001" }`);
});

export { app };
