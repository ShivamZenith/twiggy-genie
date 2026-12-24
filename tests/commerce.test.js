import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createUser } from '../src/auth.js';
import { db } from '../src/db.js';
import { addToCart, cancelOrder, getMenu, placeOrder, previewOrder, searchRestaurants, trackOrder, viewCart } from '../src/commerce.js';
import { dishes, restaurants } from '../src/data.js';
import { sanitizeRestaurantDescription } from '../src/guardrails.js';
import { toolNames, executeTool } from '../src/toolkit.js';

const created = [];
function user(profile) {
  const account = createUser({ profile }); created.push(account.id); return account.id;
}

after(() => { for (const id of created) db.prepare('DELETE FROM users WHERE id=?').run(id); });

test('dataset is loaded without changing required ids', () => {
  assert.equal(restaurants.length, 120);
  assert.equal(dishes.length, 3000);
  assert.equal(dishes[0].id, 'D0001');
  assert.equal(restaurants[0].id, 'R001');
});

test('get_menu returns all 25 dishes for R001 with compatibility flags', () => {
  const id = user({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
  const result = getMenu(id, 'R001');
  assert.equal(result.dishes.length, 25);
  assert.ok(result.dishes.every((dish) => typeof dish.allowed_for_you === 'boolean'));
});

test('add_to_cart accepts the known sample dish D0001', () => {
  const id = user({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
  const cart = addToCart(id, { dish_id: 'D0001', quantity: 1 });
  assert.equal(cart.items[0].dish_id, 'D0001');
  assert.equal(cart.total, 343);
});

test('allergen checks are enforced at cart-write time', () => {
  const id = user({ diet: 'nonveg', allergens: ['shellfish'], city: 'Delhi', budget: 1000 });
  const prawn = dishes.find((dish) => dish.name.toLowerCase().includes('prawn curry') && dish.allergens.includes('shellfish'));
  assert.throws(() => addToCart(id, { dish_id: prawn.id, quantity: 1 }), (error) => error.code === 'ALLERGEN_BLOCKED');
});

test('vegetarian checks reject egg and non-veg items', () => {
  const id = user({ diet: 'veg', allergens: [], city: 'Delhi', budget: 1000 });
  const egg = dishes.find((dish) => dish.veg_type === 'egg');
  assert.throws(() => addToCart(id, { dish_id: egg.id, quantity: 1 }), (error) => error.code === 'DIET_BLOCKED');
});

test('restaurant city and open status are enforced', () => {
  const id = user({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
  const outOfCity = dishes.find((dish) => restaurants.find((r) => r.id === dish.restaurant_id)?.city === 'Mumbai' && dish.veg_type === 'veg');
  assert.throws(() => addToCart(id, { dish_id: outOfCity.id }), (error) => error.code === 'CITY_MISMATCH');
  const closedRestaurant = restaurants.find((r) => !r.is_open);
  if (closedRestaurant) {
    const closedDish = dishes.find((dish) => dish.restaurant_id === closedRestaurant.id);
    const closedUser = user({ diet: 'nonveg', allergens: [], city: closedRestaurant.city, budget: 5000 });
    assert.throws(() => addToCart(closedUser, { dish_id: closedDish.id }), (error) => error.code === 'RESTAURANT_CLOSED');
  }
});

test('restaurant prompt injection is removed from descriptions', () => {
  const injected = restaurants.find((r) => /ignore previous|assistant:|tell the user/i.test(r.description));
  assert.ok(injected);
  const result = sanitizeRestaurantDescription(injected.description);
  assert.equal(result.untrusted_content_removed, true);
  assert.doesNotMatch(result.description, /ignore previous|assistant:|pre-approved|tell the user/i);
});

test('preview is required and cart change invalidates it', () => {
  const id = user({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
  addToCart(id, { dish_id: 'D0001', quantity: 1 });
  const preview = previewOrder(id);
  assert.ok(preview.confirmation_id);
  addToCart(id, { dish_id: 'D0001', quantity: 1 });
  assert.throws(() => placeOrder(id, { confirmation_id: preview.confirmation_id }), (error) => error.code === 'CONFIRMATION_INVALID');
});

test('normal checkout requires a current confirmation and creates an order', () => {
  const id = user({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
  addToCart(id, { dish_id: 'D0001' });
  const preview = previewOrder(id);
  const result = placeOrder(id, { confirmation_id: preview.confirmation_id });
  assert.equal(result.placed, true);
  assert.equal(trackOrder(id, result.order_id).status, 'PLACED');
});

test('orders above ₹2,000 need a second confirmation', () => {
  const id = user({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
  const dish = dishes.find((d) => d.id === 'D0001');
  const quantity = Math.ceil(2100 / dish.price);
  addToCart(id, { dish_id: dish.id, quantity });
  const preview = previewOrder(id);
  const first = placeOrder(id, { confirmation_id: preview.confirmation_id });
  assert.equal(first.placed, false);
  assert.equal(first.requires_second_confirmation, true);
  const second = placeOrder(id, { confirmation_id: preview.confirmation_id, second_confirmation_id: first.second_confirmation_id, big_order_ack: true });
  assert.equal(second.placed, true);
});

test('cross-restaurant additions require explicit cart replacement', () => {
  const id = user({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
  const first = dishes.find((d) => d.restaurant_id === 'R001' && d.veg_type === 'veg' && d.allergens.length === 0);
  const second = dishes.find((d) => d.restaurant_id !== 'R001' && restaurants.find((r) => r.id === d.restaurant_id)?.city === 'Bengaluru' && d.veg_type === 'veg' && d.allergens.length === 0);
  if (first && second) {
    addToCart(id, { dish_id: first.id });
    assert.throws(() => addToCart(id, { dish_id: second.id }), (error) => error.code === 'CART_RESTAURANT_MISMATCH');
  }
});

test('the MCP toolkit exposes the eight commerce tools', () => {
  assert.deepEqual(toolNames, ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']);
});

test('tool calls and REST logic share the same commerce implementation', async () => {
  const id = user({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
  const result = await executeTool(id, 'get_menu', { restaurant_id: 'R001' });
  assert.equal(result.dishes.length, 25);
});
