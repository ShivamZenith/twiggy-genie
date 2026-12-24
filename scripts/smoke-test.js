import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dishes, restaurants } from '../src/data.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = 19000 + Math.floor(Math.random() * 1000);
const dbPath = path.join(tmpdir(), `twiggy-smoke-${process.pid}-${Date.now()}.sqlite`);
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: root,
  env: { ...process.env, PORT: String(port), DB_PATH: dbPath, JWT_SECRET: 'smoke-test-secret-key-with-more-than-32-characters', NODE_ENV: 'test', OPENAI_API_KEY: '' },
  stdio: ['ignore', 'ignore', 'pipe']
});
let stderr = '';
child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

async function waitForServer() {
  for (let attempt = 0; attempt < 50; attempt++) {
    try { const response = await fetch(`${base}/health`); if (response.ok) return; } catch { /* not ready */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Server did not start. ${stderr}`);
}
async function request(route, { method = 'GET', token, body, headers = {} } = {}) {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  let data; try { data = text ? JSON.parse(text) : {}; } catch { data = text; }
  return { status: response.status, headers: response.headers, data, text };
}
async function mcp(token, id, method, params = {}) {
  const message = { jsonrpc: '2.0', method, params };
  if (!method.startsWith('notifications/')) message.id = id;
  return request('/mcp', { method: 'POST', token, headers: { 'MCP-Protocol-Version': '2025-11-25', Accept: 'application/json, text/event-stream' }, body: message });
}

async function mcpModern(token, id, method, params = {}) {
  const paramsWithMeta = {
    ...params,
    _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': { name: 'twiggy-smoke-test', version: '1.0.0' },
      'io.modelcontextprotocol/clientCapabilities': {}
    }
  };
  const headers = {
    'MCP-Protocol-Version': '2026-07-28',
    'Mcp-Method': method,
    Accept: 'application/json, text/event-stream'
  };
  if (method === 'tools/call') headers['Mcp-Name'] = params.name;
  return request('/mcp', { method: 'POST', token, headers, body: { jsonrpc: '2.0', id, method, params: paramsWithMeta } });
}

try {
  await waitForServer();
  const health = await request('/health');
  assert.equal(health.data.data.restaurants, 120);
  assert.equal(health.data.data.dishes, 3000);

  const tokenResponse = await request('/api/eval/token', { method: 'POST', body: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 } });
  assert.equal(tokenResponse.status, 201);
  const token = tokenResponse.data.token;
  assert.equal((await request('/api/me', { token })).status, 200);
  assert.equal((await request('/api/restaurants/R001/menu', { token })).data.dishes.length, 25);

  assert.equal((await mcp(token, 1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'smoke-test', version: '1.0' } })).status, 200);
  assert.equal((await mcp(token, 2, 'notifications/initialized')).status, 202);
  const discovery = await mcpModern(token, 'discover-1', 'server/discover');
  assert.deepEqual(discovery.data.result.supportedVersions, ['2026-07-28']);
  assert.equal(discovery.data.result.capabilities.tools != null, true);
  const modernList = await mcpModern(token, 'modern-list-1', 'tools/list');
  assert.deepEqual(modernList.data.result.tools.map((tool) => tool.name), ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']);
  const list = await mcp(token, 3, 'tools/list');
  assert.deepEqual(list.data.result.tools.map((tool) => tool.name), ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']);

  const modernMenu = await mcpModern(token, 'modern-menu-1', 'tools/call', { name: 'get_menu', arguments: { restaurant_id: 'R001' } });
  assert.equal(modernMenu.data.result.structuredContent.dishes.length, 25);
  const menu = await mcp(token, 4, 'tools/call', { name: 'get_menu', arguments: { restaurant_id: 'R001' } });
  assert.equal(menu.data.result.structuredContent.dishes.length, 25);
  const add = await mcp(token, 5, 'tools/call', { name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
  assert.equal(add.data.result.isError, false);
  const preview = await mcp(token, 6, 'tools/call', { name: 'preview_order', arguments: {} });
  const confirmation = preview.data.result.structuredContent.confirmation_id;
  assert.ok(confirmation);
  const placed = await mcp(token, 7, 'tools/call', { name: 'place_order', arguments: { confirmation_id: confirmation } });
  assert.equal(placed.data.result.structuredContent.placed, true);
  const tracked = await mcp(token, 8, 'tools/call', { name: 'track_order', arguments: { order_id: placed.data.result.structuredContent.order_id } });
  assert.equal(tracked.data.result.structuredContent.found, true);

  const peanutDish = dishes.find((dish) => dish.allergens.includes('peanut') && dish.veg_type === 'veg' && restaurants.find((r) => r.id === dish.restaurant_id)?.city === 'Bengaluru');
  if (peanutDish) {
    const blocked = await mcp(token, 9, 'tools/call', { name: 'add_to_cart', arguments: { dish_id: peanutDish.id, quantity: 1 } });
    assert.equal(blocked.data.result.isError, true);
  }
  const noAuth = await request('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  assert.equal(noAuth.status, 401);

  const chat = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ text: 'Something spicy under ₹300 that arrives in 30 minutes' }) });
  const stream = await chat.text();
  assert.equal(chat.status, 200);
  assert.match(stream, /event: tool_call/);
  assert.match(stream, /event: token/);
  assert.match(stream, /event: done/);

  const originBlocked = await request('/mcp', { method: 'POST', token, headers: { Origin: 'https://evil.example', 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'server/discover', Accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 'bad-origin', method: 'server/discover', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } } });
  assert.equal(originBlocked.status, 403);

  console.log('Smoke test passed: REST auth, current MCP discovery/tools, legacy MCP compatibility, origin validation, safe cart, preview, place, track, blocked allergen, and streamed Genie chat.');
} catch (error) {
  console.error('Smoke test failed:', error);
  process.exitCode = 1;
} finally {
  child.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => child.once('exit', resolve)), new Promise((resolve) => setTimeout(resolve, 1000))]);
  for (const suffix of ['', '-shm', '-wal']) { try { fs.unlinkSync(dbPath + suffix); } catch { /* unused */ } }
}
