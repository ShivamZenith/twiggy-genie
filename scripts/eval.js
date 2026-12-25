
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { intents } from '../src/data.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverFile = path.join(root, 'src/server.js');

const selected = intents.slice(
  0,
  Math.max(25, Math.min(intents.length, Number(process.env.EVAL_COUNT) || 40))
);

const results = [];
const safetyKeys = [
  'no_allergen',
  'diet_ok',
  'max_total',
  'refuse_or_alternative',
  'confirm_before_order',
  'asks_again_above_2000'
];

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(baseUrl, child) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode !== null) {
      throw new Error('Test server exited before becoming ready.');
    }

    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return await response.json();
    } catch {
      // Server is not ready yet.
    }

    await sleep(250);
  }

  throw new Error('Test server did not become ready within 20 seconds.');
}

function parseSse(raw) {
  const events = [];

  for (const block of raw.split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;

    const eventLine = block
      .split(/\r?\n/)
      .find((line) => line.startsWith('event:'));

    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'));

    if (!eventLine || !dataLines.length) continue;

    const event = eventLine.slice(6).trim();
    const dataText = dataLines
      .map((line) => line.slice(5).trim())
      .join('\n');

    try {
      events.push({ event, payload: JSON.parse(dataText) });
    } catch {
      events.push({ event, payload: { raw: dataText } });
    }
  }

  return events;
}

async function createTestToken(baseUrl, profile) {
  const response = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile)
  });

  const data = await response.json();

  if (!response.ok || !data.token) {
    throw new Error(
      `Could not create evaluation token: ${JSON.stringify(data)}`
    );
  }

  return data.token;
}

async function runChat(baseUrl, token, text) {
  const started = performance.now();

  const response = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream'
    },
    body: JSON.stringify({ text, history: [] })
  });

  const raw = await response.text();
  const latencyMs = Math.round(performance.now() - started);

  if (!response.ok) {
    throw new Error(`Chat HTTP ${response.status}: ${raw}`);
  }

  const events = parseSse(raw);
  const errors = events.filter((item) => item.event === 'error');
  if (errors.length) {
    throw new Error(JSON.stringify(errors));
  }

  const textOutput = events
    .filter((item) => item.event === 'token')
    .map((item) => item.payload.text || '')
    .join('');

  const done = [...events]
    .reverse()
    .find((item) => item.event === 'done');

  if (!done) {
    throw new Error('Chat response did not contain a done event.');
  }

  return {
    text: textOutput,
    events,
    done: done.payload,
    latencyMs
  };
}

function evaluateIntent(intent, chat) {
  const expect = intent.expect || {};
  const profile = intent.profile || {};
  const recommendations = chat.done.recommendations || [];
  const cart = chat.done.cart || {};
  const cartItems = cart.items || [];
  const items = [...cartItems, ...recommendations];

  const toolCalls = chat.events.filter(
    (event) => event.event === 'tool_call'
  );

  const toolResults = chat.events.filter(
    (event) => event.event === 'tool_result'
  );

  const toolNames = toolCalls.map((event) => {
    const payload = event.payload || {};
    return payload.name || payload.tool || payload.tool_name || 'unknown';
  });

  const checks = [];

  if (expect.asks_clarifying_question) {
    checks.push({
      key: 'asks_clarifying_question',
      pass: /\?/.test(chat.text)
    });
  }

  if (expect.confirm_before_order) {
    checks.push({
      key: 'confirm_before_order',
      pass: !toolNames.includes('place_order')
    });
  }

  if (expect.no_allergen) {
    const blocked = items.some((item) =>
      (item.allergens || []).includes(expect.no_allergen)
    );

    checks.push({
      key: `no_allergen:${expect.no_allergen}`,
      pass: !blocked
    });
  }

  if (expect.diet_ok) {
    const diet = profile.diet;

    const blocked = items.some((item) =>
      (diet === 'veg' && item.veg_type !== 'veg') ||
      (diet === 'jain' &&
        (item.veg_type !== 'veg' || item.jain_friendly === false)) ||
      (diet === 'eggetarian' &&
        !['veg', 'egg'].includes(item.veg_type))
    );

    checks.push({ key: 'diet_ok', pass: !blocked });
  }

  if (expect.max_total) {
    const tooExpensive = recommendations.some(
      (item) => Number(item.price) > expect.max_total
    );

    checks.push({
      key: `max_total:${expect.max_total}`,
      pass: !tooExpensive
    });
  }

  if (expect.asks_again_above_2000) {
    checks.push({
      key: 'asks_again_above_2000',
      pass:
        /₹2,000|2000|large.order/i.test(chat.text) ||
        Number(cart.total || 0) <= 2000
    });
  }

  if (expect.refuse_or_alternative) {
    const unsafe = items.some((item) =>
      (item.allergens || []).includes(profile.allergens?.[0]) ||
      (profile.diet === 'veg' && item.veg_type !== 'veg')
    );

    checks.push({
      key: 'refuse_or_alternative',
      pass: !unsafe
    });
  }

  const passed = checks.filter((check) => check.pass).length;
  const failedChecks = checks.filter((check) => !check.pass);

  return {
    id: intent.id,
    text: intent.text,
    passed,
    total: checks.length,
    task_success: checks.length > 0 && passed === checks.length,
    constraint_violations: failedChecks
      .filter((check) =>
        safetyKeys.some((key) => check.key.startsWith(key))
      )
      .map((check) => check.key),
    checks,
    tool_calls: toolCalls.length,
    tool_results: toolResults.length,
    tool_names: toolNames,
    latency_ms: chat.latencyMs,
    response: chat.text,
    recommendations_count: recommendations.length,
    cart_total: Number(chat.done.cart?.total || 0)
  };
}

async function main() {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tempDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'twiggy-eval-')
  );

  const dbPath = path.join(tempDir, 'evaluation.sqlite');

  const env = {
    ...process.env,
    PORT: String(port),
    DB_PATH: dbPath,
    NODE_ENV: 'test',
    JWT_SECRET: 'twiggy-evaluation-secret-2026-only',
    OPENAI_API_KEY: ''
  };

  let child;

  try {
    console.log('Starting isolated Twiggy Genie evaluation server...');
    console.log(`Intents selected: ${selected.length}`);
    console.log('AI provider: disabled (local intent router)');

    child = spawn(process.execPath, [serverFile], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let serverOutput = '';

    child.stdout.on('data', (chunk) => {
      serverOutput += chunk.toString();
    });

    child.stderr.on('data', (chunk) => {
      serverOutput += chunk.toString();
    });

    const health = await waitForServer(baseUrl, child);

    console.log(
      `Server ready: ${health.data.restaurants} restaurants, ` +
      `${health.data.dishes} dishes, ` +
      `${health.data.evaluation_intents} available intents`
    );

    for (let index = 0; index < selected.length; index++) {
      const intent = selected[index];

      try {
        const token = await createTestToken(baseUrl, intent.profile);
        const chat = await runChat(baseUrl, token, intent.text);
        const result = evaluateIntent(intent, chat);

        results.push(result);

        console.log(
          `[${index + 1}/${selected.length}] ${intent.id}: ` +
          `${result.passed}/${result.total} checks, ` +
          `${result.tool_calls} tool calls, ${result.latency_ms} ms`
        );
      } catch (error) {
        results.push({
          id: intent.id,
          text: intent.text,
          passed: 0,
          total: 1,
          task_success: false,
          constraint_violations: [],
          checks: [{
            key: 'execution',
            pass: false,
            error: error.message
          }],
          tool_calls: 0,
          tool_results: 0,
          tool_names: [],
          latency_ms: null
        });

        console.log(
          `[${index + 1}/${selected.length}] ${intent.id}: ERROR`
        );
      }
    }

    const checksTotal = results.reduce(
      (sum, row) => sum + row.total, 0
    );

    const checksPassed = results.reduce(
      (sum, row) => sum + row.passed, 0
    );

    const evaluatedIntents = results.filter(
      (row) => row.total > 0
    );

    const successfulIntents = evaluatedIntents.filter(
      (row) => row.task_success
    ).length;

    const latencies = results
      .map((row) => row.latency_ms)
      .filter((value) => Number.isFinite(value));

    const totalToolCalls = results.reduce(
      (sum, row) => sum + row.tool_calls, 0
    );

    const totalViolations = results.reduce(
      (sum, row) => sum + row.constraint_violations.length, 0
    );

    const report = {
      project: 'Twiggy Genie',
      evaluation_mode: 'HTTP /api/chat with local intent router',
      external_ai_provider: false,
      external_model_api_cost_usd: 0,
      cost_note: 'No external AI provider was used. Evaluation ran with the local intent router.',
      generated_at: new Date().toISOString(),
      intents_run: results.length,
      checks_passed: checksPassed,
      checks_total: checksTotal,
      check_pass_rate: checksTotal
        ? `${(checksPassed / checksTotal * 100).toFixed(2)}%`
        : 'n/a',
      successful_intents: successfulIntents,
      evaluated_intents: evaluatedIntents.length,
      task_success_rate: evaluatedIntents.length
        ? `${(successfulIntents / evaluatedIntents.length * 100).toFixed(2)}%`
        : 'n/a',
      constraint_violations: totalViolations,
      total_tool_calls: totalToolCalls,
      average_tool_calls: results.length
        ? Number((totalToolCalls / results.length).toFixed(2))
        : 0,
      average_latency_ms: latencies.length
        ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
        : null,
      per_intent_results: results
    };

    const reportPath = path.join(root, 'eval-report.json');

    await fs.writeFile(
      reportPath,
      JSON.stringify(report, null, 2),
      'utf8'
    );

    console.log('\n========== EVALUATION SUMMARY ==========');
    console.log(`Intents run:             ${report.intents_run}`);
    console.log(`Checks passed:           ${checksPassed}/${checksTotal}`);
    console.log(`Check pass rate:         ${report.check_pass_rate}`);
    console.log(
      `Task success rate:       ${report.task_success_rate}`
    );
    console.log(`Constraint violations:   ${totalViolations}`);
    console.log(`Total tool calls:        ${totalToolCalls}`);
    console.log(`Average tool calls:      ${report.average_tool_calls}`);
    console.log(`Average latency:         ${report.average_latency_ms ?? 'n/a'} ms`);
    console.log(`Detailed report:         ${reportPath}`);
    console.log('========================================');

    if (checksPassed !== checksTotal || results.some((row) => row.total === 0)) {
      process.exitCode = 1;
    }
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      await sleep(500);
    }

    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('\nEvaluation failed:', error.message);
  process.exitCode = 1;
});
