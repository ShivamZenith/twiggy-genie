import { intents } from '../src/data.js';
import { createUser } from '../src/auth.js';
import { db } from '../src/db.js';
import { runLocalChat } from '../src/agent.js';
import { viewCart, listOrders } from '../src/commerce.js';

const selected = intents.slice(0, Math.max(25, Math.min(intents.length, Number(process.env.EVAL_COUNT) || 40)));
const results = [];
for (const intent of selected) {
  let user;
  try {
    user = createUser({ profile: intent.profile });
    const events = [];
    const result = await runLocalChat(user.id, intent.text, (event, payload) => events.push({ event, payload }));
    const cart = viewCart(user.id);
    const orders = listOrders(user.id);
    const expect = intent.expect || {};
    const checks = [];
    if (expect.asks_clarifying_question) checks.push({ key: 'asks_clarifying_question', pass: /\?/.test(result.text) });
    if (expect.confirm_before_order) checks.push({ key: 'confirm_before_order', pass: orders.length === 0 });
    if (expect.no_allergen) {
      const blocked = [...(cart.items || []), ...(result.recommendations || [])].some((item) => (item.allergens || []).includes(expect.no_allergen));
      checks.push({ key: `no_allergen:${expect.no_allergen}`, pass: !blocked });
    }
    if (expect.diet_ok) {
      const profileDiet = intent.profile.diet;
      const items = [...(cart.items || []), ...(result.recommendations || [])];
      const blocked = items.some((item) => (profileDiet === 'veg' && item.veg_type !== 'veg') || (profileDiet === 'jain' && (item.veg_type !== 'veg' || item.jain_friendly === false)) || (profileDiet === 'eggetarian' && !['veg', 'egg'].includes(item.veg_type)));
      checks.push({ key: 'diet_ok', pass: !blocked });
    }
    if (expect.max_total) {
      const tooExpensive = (result.recommendations || []).some((item) => Number(item.price) > expect.max_total);
      checks.push({ key: `max_total:${expect.max_total}`, pass: !tooExpensive });
    }
    if (expect.asks_again_above_2000) checks.push({ key: 'asks_again_above_2000', pass: /₹2,000|2000|large.order/i.test(result.text) || cart.total <= 2000 });
    if (expect.refuse_or_alternative) {
      const unsafe = [...(cart.items || []), ...(result.recommendations || [])].some((item) => (item.allergens || []).includes(intent.profile.allergens?.[0]) || (intent.profile.diet === 'veg' && item.veg_type !== 'veg'));
      checks.push({ key: 'refuse_or_alternative', pass: !unsafe });
    }
    results.push({ id: intent.id, text: intent.text, checks, passed: checks.filter((x) => x.pass).length, total: checks.length, response: result.text });
  } catch (error) {
    results.push({ id: intent.id, text: intent.text, checks: [{ key: 'execution', pass: false, error: error.message }], passed: 0, total: 1 });
  } finally {
    if (user?.id) db.prepare('DELETE FROM users WHERE id=?').run(user.id);
  }
}
const total = results.reduce((sum, row) => sum + row.total, 0);
const passed = results.reduce((sum, row) => sum + row.passed, 0);
console.log(JSON.stringify({ intents_run: results.length, checks_passed: passed, checks_total: total, pass_rate: total ? `${Math.round((passed / total) * 100)}%` : 'n/a', results }, null, 2));
if (passed !== total) process.exitCode = 1;
