import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createUser } from '../src/auth.js';
import { db } from '../src/db.js';
import { addToCart, getMenu, viewCart } from '../src/commerce.js';
import { restaurants } from '../src/data.js';
import { runLocalChat } from '../src/agent.js';

const createdUsers = [];
function createTestUser(profile) {
  const user = createUser({ profile });
  createdUsers.push(user.id);
  return user;
}

after(() => {
  for (const id of createdUsers) db.prepare('DELETE FROM users WHERE id=?').run(id);
});

function findLessSpicyPair() {
  for (const restaurant of restaurants.filter((item) => item.is_open)) {
    const user = createTestUser({
      diet: 'nonveg', allergens: [], city: restaurant.city,
      budget: 10000, address: `Test address, ${restaurant.city}`
    });
    const menu = getMenu(user.id, restaurant.id).dishes.filter((dish) => dish.allowed_for_you);
    const allergenWords = /\b(peanut|groundnut|milk|dairy|lactose|egg|wheat|gluten|soy|prawn|shrimp|crab|shellfish|almond|cashew)\b/i;
    const oldDish = [...menu].sort((a, b) => b.spice_level - a.spice_level).find((dish) =>
      !allergenWords.test(dish.name) && menu.some((candidate) => candidate.id !== dish.id && candidate.spice_level < dish.spice_level)
    );
    if (oldDish) return { user, restaurant, oldDish };
  }
  throw new Error('Dataset has no open restaurant with two different spice levels.');
}

test('Genie changes a single cart line to the requested quantity', async () => {
  const user = createTestUser({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000, address: 'Test, Bengaluru' });
  addToCart(user.id, { dish_id: 'D0001', quantity: 1 });

  const events = [];
  const answer = await runLocalChat(user.id, 'make it two', (event, payload) => events.push({ event, payload }));
  const cart = viewCart(user.id);

  assert.match(answer.text, /quantity 2/i);
  assert.equal(cart.items.length, 1);
  assert.equal(cart.items[0].quantity, 2);
  assert.deepEqual(events.filter((item) => item.event === 'tool_call').map((item) => item.payload.name), ['view_cart', 'add_to_cart']);
});

test('Genie swaps a named cart item for a safer less-spicy dish and preserves quantity', async () => {
  const { user, restaurant, oldDish } = findLessSpicyPair();
  addToCart(user.id, { dish_id: oldDish.id, quantity: 2 });

  const events = [];
  const answer = await runLocalChat(user.id, `swap the ${oldDish.name} for something less spicy`, (event, payload) => events.push({ event, payload }));
  const cart = viewCart(user.id);
  const menu = getMenu(user.id, restaurant.id).dishes;

  assert.match(answer.text, /replaced/i);
  assert.equal(cart.items.length, 1);
  assert.notEqual(cart.items[0].dish_id, oldDish.id);
  assert.equal(cart.items[0].quantity, 2);
  const replacement = menu.find((dish) => dish.id === cart.items[0].dish_id);
  assert.ok(replacement);
  assert.ok(replacement.allowed_for_you);
  assert.ok(replacement.spice_level < oldDish.spice_level);
  assert.deepEqual(events.filter((item) => item.event === 'tool_call').map((item) => item.payload.name), ['view_cart', 'get_menu', 'add_to_cart']);
});

test('Genie asks which item to edit when the cart has multiple lines and none is named', async () => {
  const { user, restaurant, oldDish } = findLessSpicyPair();
  const otherDish = getMenu(user.id, restaurant.id).dishes.find((dish) =>
    dish.allowed_for_you && dish.id !== oldDish.id
  );
  assert.ok(otherDish, 'test restaurant should have another safe dish');
  addToCart(user.id, { dish_id: oldDish.id, quantity: 1 });
  addToCart(user.id, { dish_id: otherDish.id, quantity: 1 });

  const before = viewCart(user.id);
  const answer = await runLocalChat(user.id, 'make it two');
  const afterCart = viewCart(user.id);

  assert.match(answer.text, /which cart item/i);
  assert.deepEqual(afterCart.items.map((item) => item.quantity), before.items.map((item) => item.quantity));
});
