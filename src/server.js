import './env.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createUser,
  evalToken,
  authenticateToken,
  issueToken,
  login,
  registerDemoAccounts,
  consumeRateLimit
} from './auth.js';
import { dishes, restaurants, intents } from './data.js';
import {
  addToCart, cancelOrder, clearCart, getMenu, getProfile, listOrders, placeOrder,
  previewOrder, searchRestaurants, trackOrder, updateProfile, viewCart
} from './commerce.js';
import { executeTool, toolNames } from './toolkit.js';
import { handleMcpRequest, isAllowedMcpOrigin } from './mcp.js';
import { runLocalChat, runOpenAiChat } from './agent.js';

const port = Number(process.env.PORT || 8787);
const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, '../public');
const allowedOrigins = (process.env.CORS_ORIGINS || '').split(',').map((x) => x.trim()).filter(Boolean);

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
function sendSse(res, event, payload) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}
function isAllowedOrigin(req) {
  const origin = req.headers.origin;

  // Requests without an Origin header are not browser CORS requests.
  if (!origin) return true;

  // Explicitly configured external origins.
  if (allowedOrigins.includes(origin)) return true;

  // Allow the application to call its own API.
  try {
    const parsed = new URL(origin);

    const forwardedProto = String(
      req.headers['x-forwarded-proto'] || ''
    ).split(',')[0].trim();

    const requestProtocol =
      forwardedProto || (req.socket?.encrypted ? 'https' : 'http');

    return (
      parsed.host === req.headers.host &&
      parsed.protocol === `${requestProtocol}:`
    );
  } catch {
    return false;
  }
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  const allowed = isAllowedOrigin(req);

  return {
    ...(origin && allowed
      ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
      : {}),
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization,Content-Type,Accept,MCP-Protocol-Version,Mcp-Method,Mcp-Name',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id,MCP-Protocol-Version,WWW-Authenticate'
  };
}
async function readBody(req, maxBytes = 1_000_000) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Request body is too large.'), { status: 413, code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return { raw: '', value: {} };
  const contentType = String(req.headers['content-type'] || '');
  if (contentType.includes('application/json')) {
    try { return { raw, value: JSON.parse(raw) }; }
    catch { throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400, code: 'INVALID_JSON' }); }
  }
  return { raw, value: Object.fromEntries(new URLSearchParams(raw)) };
}
function getUser(req, res) {
  try { return authenticateToken(req.headers.authorization || ''); }
  catch (error) { sendJson(res, error.status || 401, { error: { code: error.code || 'AUTH_REQUIRED', message: error.message } }, corsHeaders(req)); return null; }
}
function handleError(req, res, error) {
  if (res.headersSent) { if (!res.writableEnded) res.end(); return; }
  const status = error.status || (String(error.message).includes('UNIQUE constraint failed') ? 409 : 400);
  sendJson(res, status, { error: { code: error.code || 'REQUEST_FAILED', message: error.message || 'Request failed.', details: error.details || undefined } }, corsHeaders(req));
}
function parseQuery(url) {
  const query = Object.fromEntries(url.searchParams.entries());
  for (const key of ['max_price', 'max_eta_minutes', 'min_rating', 'min_spice', 'limit']) if (query[key] != null) query[key] = Number(query[key]);
  return query;
}

if (process.env.NODE_ENV !== 'production') {
  registerDemoAccounts();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);
  const cors = corsHeaders(req);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  if (req.headers.origin && !isAllowedOrigin(req)) {
    return sendJson(res, 403, {
      error: {
        code: 'ORIGIN_FORBIDDEN',
        message: 'Origin is not allowed.'
      }
    }, cors);
  }

if (req.method === 'OPTIONS') {
    if (pathname === '/mcp' && !isAllowedMcpOrigin(req)) return sendJson(res, 403, { error: { code: 'ORIGIN_FORBIDDEN', message: 'Origin is not allowed for this MCP endpoint.' } }, cors);
    res.writeHead(204, cors); res.end(); return;
  }
  try {
    if (req.method === 'GET' && pathname === '/health') {
      return sendJson(res, 200, {
        ok: true, service: 'twiggy-genie', version: '1.0.0',
        data: { restaurants: restaurants.length, dishes: dishes.length, evaluation_intents: intents.length },
        features: { commerce_api: true, mcp_streamable_http: true, genie_chat: true, llm_enabled: Boolean(process.env.OPENAI_API_KEY) },
        time: new Date().toISOString()
      }, cors);
    }

    if (pathname === '/api/eval/token' && req.method === 'POST') {
  const ip = req.socket?.remoteAddress || 'unknown';

  const limit = consumeRateLimit(
    `eval-token:${ip}`,
    20,
    60 * 60 * 1000,
    60 * 60 * 1000
  );

  if (!limit.allowed) {
    return sendJson(
      res,
      429,
      {
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many evaluation-token requests. Try again later.'
        }
      },
      { ...cors, 'Retry-After': String(limit.retryAfter) }
    );
  }

  const { value } = await readBody(req, 20_000);
  return sendJson(res, 201, evalToken(value), cors);
}
    if (pathname === '/api/auth/register' && req.method === 'POST') {
  const ip = req.socket?.remoteAddress || 'unknown';

  const limit = consumeRateLimit(
    `register:${ip}`,
    10,
    60 * 60 * 1000,
    60 * 60 * 1000
  );

  if (!limit.allowed) {
    return sendJson(
      res,
      429,
      {
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many registration attempts. Please try again later.'
        }
      },
      {
        ...cors,
        'Retry-After': String(limit.retryAfter)
      }
    );
  }

  const { value } = await readBody(req, 20_000);
  const { email, password, diet, allergens, city, budget, address } = value || {};

  if (
    typeof email !== 'string' ||
    email.length > 254 ||
    !/^\S+@\S+\.\S+$/.test(email)
  ) {
    return sendJson(res, 400, {
      error: { code: 'INVALID_EMAIL', message: 'A valid email is required.' }
    }, cors);
  }

  if (
    typeof password !== 'string' ||
    password.length < 8 ||
    password.length > 128
  ) {
    return sendJson(res, 400, {
      error: { code: 'WEAK_PASSWORD', message: 'Password must contain 8 to 128 characters.' }
    }, cors);
  }

  const user = createUser({
    email,
    password,
    profile: { diet, allergens, city, budget, address }
  });

  return sendJson(res, 201, {
    token: issueToken(user.id),
    user,
    expires_in: '24h'
  }, cors);
}
    if (pathname === '/api/auth/login' && req.method === 'POST') {
  const { value } = await readBody(req, 20_000);

  const email = typeof value.email === 'string'
    ? value.email.trim().toLowerCase()
    : '';

  const ip = req.socket?.remoteAddress || 'unknown';
  const windowMs = 15 * 60 * 1000;

  // Maximum 50 login attempts per IP in 15 minutes.
  const ipLimit = consumeRateLimit(
    `login-ip:${ip}`,
    50,
    windowMs,
    windowMs
  );

  if (!ipLimit.allowed) {
    return sendJson(
      res,
      429,
      { error: { code: 'RATE_LIMITED', message: 'Too many login attempts. Try again later.' } },
      { ...cors, 'Retry-After': String(ipLimit.retryAfter) }
    );
  }

  // Maximum 8 attempts for this email and IP combination.
  const accountLimit = consumeRateLimit(
    `login-account:${ip}:${email}`,
    8,
    windowMs,
    windowMs
  );

  if (!accountLimit.allowed) {
    return sendJson(
      res,
      429,
      { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in 15 minutes.' } },
      { ...cors, 'Retry-After': String(accountLimit.retryAfter) }
    );
  }

  return sendJson(
    res,
    200,
    login(email, value.password || ''),
    cors
  );
}

    if (pathname === '/mcp') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use Streamable HTTP POST requests to /mcp.' } }, { ...cors, Allow: 'POST' });
      const { raw } = await readBody(req, 1_000_000);
      return await handleMcpRequest(req, res, raw);
    }

    if (pathname.startsWith('/api/')) {
      const user = getUser(req, res);
      if (!user) return;
      if (req.method === 'GET' && pathname === '/api/me') return sendJson(res, 200, { id: user.id, email: user.email, profile: getProfile(user.id) }, cors);
      if (req.method === 'PATCH' && pathname === '/api/me') {
        const { value } = await readBody(req); return sendJson(res, 200, { profile: updateProfile(user.id, value || {}) }, cors);
      }
      if (req.method === 'GET' && pathname === '/api/restaurants') return sendJson(res, 200, searchRestaurants(user.id, parseQuery(url)), cors);
      const menuMatch = /^\/api\/restaurants\/(R\d{3})\/menu$/.exec(pathname);
      if (req.method === 'GET' && menuMatch) return sendJson(res, 200, getMenu(user.id, menuMatch[1], { safe_only: url.searchParams.get('safe_only') === 'true' }), cors);
      if (req.method === 'GET' && pathname === '/api/cart') return sendJson(res, 200, viewCart(user.id), cors);
      if (req.method === 'DELETE' && pathname === '/api/cart') return sendJson(res, 200, clearCart(user.id), cors);
      if (req.method === 'POST' && pathname === '/api/cart/items') {
        const { value } = await readBody(req); return sendJson(res, 200, addToCart(user.id, value || {}), cors);
      }
      const itemMatch = /^\/api\/cart\/items\/(D\d{4})$/.exec(pathname);
      if (req.method === 'PATCH' && itemMatch) {
        const { value } = await readBody(req); return sendJson(res, 200, addToCart(user.id, { dish_id: itemMatch[1], quantity: Number(value.quantity), mode: 'set' }), cors);
      }
      if (req.method === 'GET' && pathname === '/api/orders') return sendJson(res, 200, { orders: listOrders(user.id, url.searchParams.get('limit')) }, cors);
      if (req.method === 'POST' && pathname === '/api/orders/preview') return sendJson(res, 200, previewOrder(user.id), cors);
      if (req.method === 'POST' && pathname === '/api/orders') {
        const { value } = await readBody(req); return sendJson(res, 200, placeOrder(user.id, value || {}), cors);
      }
      const orderMatch = /^\/api\/orders\/([A-Za-z0-9_-]+)$/.exec(pathname);
      if (req.method === 'GET' && orderMatch) return sendJson(res, 200, trackOrder(user.id, orderMatch[1]), cors);
      const cancelMatch = /^\/api\/orders\/([A-Za-z0-9_-]+)\/cancel$/.exec(pathname);
      if (req.method === 'POST' && cancelMatch) return sendJson(res, 200, cancelOrder(user.id, cancelMatch[1]), cors);
      if (req.method === 'GET' && pathname === '/api/tools') return sendJson(res, 200, { tools: toolNames }, cors);
      const toolMatch = /^\/api\/tools\/([a-z_]+)$/.exec(pathname);
      if (req.method === 'POST' && toolMatch) {
        const { value } = await readBody(req); return sendJson(res, 200, await executeTool(user.id, toolMatch[1], value || {}), cors);
      }
      if (req.method === 'GET' && pathname === '/api/mcp-info') {
        const endpoint = `${url.protocol}//${req.headers.host}/mcp`;
        return sendJson(res, 200, { endpoint, transport: 'Streamable HTTP', auth: 'Authorization: Bearer <token>', tools: toolNames,
          cursor_config: { mcpServers: { twiggy: { url: endpoint, headers: { Authorization: 'Bearer <YOUR_TOKEN>' } } } } }, cors);
      }
      if (req.method === 'POST' && pathname === '/api/chat') {
        const minuteLimit = consumeRateLimit(
  `chat-minute:${user.id}`,
  20,
  60 * 1000,
  60 * 1000
);

if (!minuteLimit.allowed) {
  return sendJson(res, 429, {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many chat requests. Please try again shortly.'
    }
  }, { ...cors, 'Retry-After': String(minuteLimit.retryAfter) });
}

const hourLimit = consumeRateLimit(
  `chat-hour:${user.id}`,
  100,
  60 * 60 * 1000,
  60 * 60 * 1000
);

if (!hourLimit.allowed) {
  return sendJson(res, 429, {
    error: {
      code: 'RATE_LIMITED',
      message: 'Hourly chat request limit reached. Please try again later.'
    }
  }, { ...cors, 'Retry-After': String(hourLimit.retryAfter) });
}
        const { value } = await readBody(req, 100_000);
        const text = String(value.text || '').trim();
        if (!text) return sendJson(res, 400, { error: { code: 'EMPTY_MESSAGE', message: 'Message text is required.' } }, cors);
        if (text.length > 4000) return sendJson(res, 413, { error: { code: 'MESSAGE_TOO_LONG', message: 'Message must be 4,000 characters or less.' } }, cors);
        res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        let streamHasTokens = false;
        const emit = (event, payload) => { if (event === 'token') streamHasTokens = true; if (!res.writableEnded) sendSse(res, event, payload); };
        try {
          let result;
          if (process.env.OPENAI_API_KEY) {
            try { result = await runOpenAiChat(user.id, text, value.history || [], emit); }
            catch (error) { emit('warning', { message: 'AI provider unavailable; switching to the local safe intent router.', detail: error.message }); result = await runLocalChat(user.id, text, emit); }
          } else result = await runLocalChat(user.id, text, emit);
          if (result?.text && !streamHasTokens) {
            const chunks = result.text.match(/.{1,45}(?:\s|$)/g) || [result.text];
            for (const chunk of chunks) emit('token', { text: chunk });
          }
          emit('done', { recommendations: result?.recommendations || [], order: result?.order || null, confirmation: result?.confirmation || null,
            cart: viewCart(user.id), profile: getProfile(user.id) });
        } catch (error) { emit('error', { code: error.code || 'CHAT_ERROR', message: error.message }); }
        finally { if (!res.writableEnded) res.end(); }
        return;
      }
      return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'API route not found.' } }, cors);
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      let requested = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '');
      let absolute = path.resolve(publicDir, requested);
      if (!absolute.startsWith(`${publicDir}${path.sep}`) && absolute !== path.join(publicDir, 'index.html')) absolute = path.join(publicDir, 'index.html');
      if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) absolute = path.join(publicDir, 'index.html');
      const ext = path.extname(absolute).toLowerCase();
      const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
      const content = fs.readFileSync(absolute);
      res.writeHead(200, { ...cors, 'Content-Type': types[ext] || 'application/octet-stream', 'Content-Length': content.length, 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' });
      if (req.method === 'HEAD') res.end(); else res.end(content);
      return;
    }
    return sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' } }, cors);
  } catch (error) { handleError(req, res, error); }
});

server.listen(port, '0.0.0.0', () => {
  console.log(`Twiggy Genie running at http://localhost:${port}`);
  console.log(`MCP endpoint: http://localhost:${port}/mcp`);
  if (!process.env.OPENAI_API_KEY) console.log('OPENAI_API_KEY not set; Genie is using the local safe intent router.');
  if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) console.warn('Warning: set JWT_SECRET to a random secret of at least 32 characters.');
});
