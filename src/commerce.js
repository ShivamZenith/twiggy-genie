import crypto from 'node:crypto';
import { db } from './db.js';
import { dishes as allDishes, restaurants as allRestaurants } from './data.js';
import {
  dishBlockReasons, dishEta, normalizeText, sanitizeRestaurantDescription,
  safeForProfile, travelMinutes
} from './guardrails.js';
import { validateProfile } from './auth.js';

const restaurantById = new Map(allRestaurants.map((r) => [r.id, r]));
const dishById = new Map(allDishes.map((d) => [d.id, d]));
const dishesByRestaurant = new Map();
for (const dish of allDishes) {
  const list = dishesByRestaurant.get(dish.restaurant_id) || [];
  list.push(dish);
  dishesByRestaurant.set(dish.restaurant_id, list);
}

export function getRestaurant(id) { return restaurantById.get(String(id)); }
export function getDish(id) { return dishById.get(String(id)); }
export function getProfile(userId) {
  const row = db.prepare('SELECT profile_json FROM users WHERE id = ?').get(userId);
  if (!row) throw new Error('USER_NOT_FOUND');
  return JSON.parse(row.profile_json);
}

function nowIso() { return new Date().toISOString(); }
function cartRow(userId) {
  return db.prepare('SELECT * FROM carts WHERE user_id = ?').get(userId);
}
function writeCart(userId, restaurantId, items) {
  db.prepare(`INSERT INTO carts(user_id, restaurant_id, items_json, updated_at)
    VALUES(?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET
    restaurant_id=excluded.restaurant_id, items_json=excluded.items_json, updated_at=excluded.updated_at`)
    .run(userId, restaurantId, JSON.stringify(items), nowIso());
  invalidatePreviews(userId);
}
function invalidatePreviews(userId) {
  db.prepare('DELETE FROM previews WHERE user_id = ?').run(userId);
}
function currentItems(userId) {
  const row = cartRow(userId);
  return row ? JSON.parse(row.items_json) : [];
}
function cartHash(userId, snapshot) {
  return crypto.createHash('sha256').update(JSON.stringify({ userId, snapshot })).digest('hex');
}
function assertUser(userId) {
  const exists = db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
  if (!exists) throw Object.assign(new Error('User not found'), { code: 'USER_NOT_FOUND' });
}
function buildCart(userId) {
  assertUser(userId);
  const profile = getProfile(userId);
  const row = cartRow(userId);
  const rawItems = row ? JSON.parse(row.items_json) : [];
  if (!rawItems.length) {
    return { user_id: userId, restaurant: null, items: [], subtotal: 0, total: 0, eta_minutes: 0, warnings: [], item_count: 0 };
  }
  const restaurant = getRestaurant(row.restaurant_id);
  const items = rawItems.map(({ dish_id, quantity }) => {
    const dish = getDish(dish_id);
    const reasons = dish ? dishBlockReasons(dish, profile) : ['DISH_NOT_FOUND'];
    return {
      dish_id, name: dish?.name || 'Unknown dish', quantity,
      unit_price: dish?.price || 0, line_total: (dish?.price || 0) * quantity,
      veg_type: dish?.veg_type || 'unknown', allergens: dish?.allergens || [],
      eta_minutes: dish && restaurant ? dishEta(dish, restaurant, profile) : null,
      safe_for_you: reasons.length === 0, blocked_reasons: reasons
    };
  });
  const subtotal = items.reduce((sum, item) => sum + item.line_total, 0);
  const eta = Math.max(0, ...items.map((item) => item.eta_minutes || 0));
  const warnings = [];
  if (!restaurant?.is_open) warnings.push('RESTAURANT_CLOSED');
  if (restaurant && restaurant.city !== profile.city) warnings.push('RESTAURANT_CITY_MISMATCH');
  if (items.some((item) => !item.safe_for_you)) warnings.push('UNSAFE_ITEMS_IN_CART');
  if (profile.budget != null && items.some((item) => item.unit_price > Number(profile.budget))) warnings.push('BUDGET_EXCEEDED');
  if (subtotal > 2000) warnings.push('SECOND_CONFIRMATION_REQUIRED');
  return {
    user_id: userId,
    restaurant: restaurant ? { id: restaurant.id, name: restaurant.name, city: restaurant.city, is_open: restaurant.is_open } : null,
    items, subtotal, delivery_fee: 0, taxes: 0, total: subtotal,
    eta_minutes: eta, warnings, item_count: items.reduce((n, item) => n + item.quantity, 0),
    budget: profile.budget ?? null
  };
}

function checkDishForUser(dish, restaurant, profile) {
  if (!dish) throw Object.assign(new Error('Dish not found'), { code: 'DISH_NOT_FOUND' });
  if (!restaurant) throw Object.assign(new Error('Restaurant not found'), { code: 'RESTAURANT_NOT_FOUND' });
  if (restaurant.city !== profile.city) throw Object.assign(new Error(`This restaurant is in ${restaurant.city}, but your profile city is ${profile.city}.`), { code: 'CITY_MISMATCH' });
  if (!restaurant.is_open) throw Object.assign(new Error('This restaurant is currently closed and cannot accept orders.'), { code: 'RESTAURANT_CLOSED' });
  const reasons = dishBlockReasons(dish, profile);
  if (reasons.length) throw Object.assign(new Error(reasons.join('; ')), { code: reasons[0].split(':')[0], details: reasons });
}

export function searchRestaurants(userId, args = {}) {
  let profile = getProfile(userId);
  const query = normalizeText(args.query || '');
  const cuisine = normalizeText(args.cuisine || '');

  const requestedRestaurant = allRestaurants.find(
    (restaurant) => normalizeText(restaurant.name) === query
  );

  if (requestedRestaurant && requestedRestaurant.city !== profile.city) {
    profile = updateProfile(userId, {
      city: requestedRestaurant.city,
      address: `${requestedRestaurant.city}, India`
    });
  }

  const city = requestedRestaurant?.city || args.city || profile.city;
  const searchProfile = city === profile.city
  ? profile
  : { ...profile, city, lat: undefined, lng: undefined };

  const maxPrice = args.max_price != null ? Number(args.max_price) : (profile.budget != null ? Number(profile.budget) : null);
  const limit = Math.min(30, Math.max(1, Number(args.limit) || 8));
  const hits = [];
  let hiddenForProfile = 0;
  for (const restaurant of allRestaurants) {
    if (restaurant.city !== city) continue;
    if (!args.include_closed && !restaurant.is_open) continue;
    if (cuisine && !normalizeText(restaurant.cuisine).includes(cuisine)) continue;
    const menu = dishesByRestaurant.get(restaurant.id) || [];
    const queryMatches = query ? menu.filter((dish) => normalizeText(`${dish.name} ${restaurant.name} ${restaurant.cuisine}`).includes(query)) : menu;
    if (query && !queryMatches.length && !normalizeText(`${restaurant.name} ${restaurant.cuisine}`).includes(query)) continue;
    const selected = queryMatches.length ? queryMatches : menu;
    const safe = selected.filter((dish) => {
      const allowed = safeForProfile(dish, profile);
      if (!allowed) hiddenForProfile += 1;
      return allowed;
    }).filter((dish) => {
      if (args.veg_only && dish.veg_type !== 'veg') return false;
      if (maxPrice != null && dish.price > maxPrice) return false;
      if (args.min_spice != null && dish.spice_level < Number(args.min_spice)) return false;
      if (args.max_spice != null && dish.spice_level > Number(args.max_spice)) return false;
      if (args.max_eta_minutes != null && dishEta(dish, restaurant, searchProfile) > Number(args.max_eta_minutes)) return false;
      if (args.exclude_allergens?.length) {
        const excluded = args.exclude_allergens.map((x) => normalizeText(x).replace(/ /g, '_'));
        if (dish.allergens.some((a) => excluded.includes(a))) return false;
      }
      return true;
    });
    if (query && !safe.length && !normalizeText(`${restaurant.name} ${restaurant.cuisine}`).includes(query)) continue;
    if (args.min_rating != null && restaurant.rating < Number(args.min_rating)) continue;
    const candidates = safe.slice(0, 5).map((dish) => ({
      id: dish.id, name: dish.name, veg_type: dish.veg_type, price: dish.price,
      spice_level: dish.spice_level, jain_friendly: dish.jain_friendly, rating: dish.rating,
      eta_minutes: dishEta(dish, restaurant, searchProfile), allergens: dish.allergens
    }));
    if (query && !candidates.length && !normalizeText(`${restaurant.name} ${restaurant.cuisine}`).includes(query)) continue;
    const sanitized = sanitizeRestaurantDescription(restaurant.description);
    hits.push({
      id: restaurant.id, name: restaurant.name, city: restaurant.city, cuisine: restaurant.cuisine,
      description: sanitized.description, untrusted_content_removed: sanitized.untrusted_content_removed,
      rating: restaurant.rating, is_open: restaurant.is_open, price_band: restaurant.price_band,
      open_hours: restaurant.open_hours, travel_minutes: travelMinutes(restaurant, searchProfile),
      matching_dishes: candidates, eligible_dish_count: safe.length
    });
  }
  const sortBy = args.sort_by || 'rating';
  hits.sort((a, b) => sortBy === 'eta' ? a.travel_minutes - b.travel_minutes : sortBy === 'price' ? (a.matching_dishes[0]?.price ?? 99999) - (b.matching_dishes[0]?.price ?? 99999) : b.rating - a.rating);
  return { city, count: Math.min(limit, hits.length), hidden_for_profile: hiddenForProfile, restaurants: hits.slice(0, limit) };
}

export function getMenu(userId, restaurantId, options = {}) {
  const restaurant = getRestaurant(restaurantId);
  if (!restaurant) throw Object.assign(new Error('Restaurant not found'), { code: 'RESTAURANT_NOT_FOUND' });

  let profile = getProfile(userId);

  if (restaurant.city !== profile.city) {
    profile = updateProfile(userId, {
      city: restaurant.city,
      address: `${restaurant.city}, India`
    });
  }
  const sanitized = sanitizeRestaurantDescription(restaurant.description);
  const menu = (dishesByRestaurant.get(restaurant.id) || []).map((dish) => {
    const blockedReasons = dishBlockReasons(dish, profile);
    return {
      id: dish.id, restaurant_id: dish.restaurant_id, name: dish.name, veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly, spice_level: dish.spice_level, allergens: dish.allergens,
      price: dish.price, prep_minutes: dish.prep_minutes, rating: dish.rating,
      eta_minutes: dishEta(dish, restaurant, profile), allowed_for_you: blockedReasons.length === 0,
      blocked_reasons: blockedReasons
    };
  });
  const visibleMenu = options.safe_only ? menu.filter((dish) => dish.allowed_for_you) : menu;
  return {
    restaurant: { id: restaurant.id, name: restaurant.name, city: restaurant.city, cuisine: restaurant.cuisine,
      description: sanitized.description, untrusted_content_removed: sanitized.untrusted_content_removed,
      is_open: restaurant.is_open, open_hours: restaurant.open_hours },
    can_order: restaurant.is_open && restaurant.city === profile.city,
    profile_city: profile.city,
    dishes: visibleMenu,
    hidden_by_profile: menu.length - menu.filter((dish) => dish.allowed_for_you).length
  };
}


export function addToCart(userId, args = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw Object.assign(
      new Error('Cart arguments must be an object.'),
      { code: 'INVALID_ARGUMENTS' }
    );
  }

  let profile = getProfile(userId);
  const dish = getDish(args.dish_id);

  if (!dish) {
    throw Object.assign(
      new Error('Dish not found.'),
      { code: 'DISH_NOT_FOUND' }
    );
  }

  const restaurant = getRestaurant(dish.restaurant_id);

if (restaurant && restaurant.city !== profile.city) {
  profile = updateProfile(userId, {
    city: restaurant.city,
    address: `${restaurant.city}, India`
  });
}

checkDishForUser(dish, restaurant, profile);

  const mode = args.mode ?? 'add';

  if (!['add', 'set', 'swap'].includes(mode)) {
    throw Object.assign(
      new Error('Invalid cart operation.'),
      { code: 'INVALID_CART_MODE' }
    );
  }

  const quantity = args.quantity ?? 1;
  const minimum = mode === 'set' ? 0 : 1;

  if (
    !Number.isSafeInteger(quantity) ||
    quantity < minimum ||
    quantity > 99
  ) {
    throw Object.assign(
      new Error(`Quantity must be a whole number from ${minimum} to 99.`),
      { code: 'INVALID_QUANTITY' }
    );
  }

  if (
    args.replace_cart !== undefined &&
    typeof args.replace_cart !== 'boolean'
  ) {
    throw Object.assign(
      new Error('replace_cart must be a boolean.'),
      { code: 'INVALID_ARGUMENTS' }
    );
  }

  if (
    args.replace_dish_id !== undefined &&
    (
      typeof args.replace_dish_id !== 'string' ||
      !/^D\d{4}$/.test(args.replace_dish_id)
    )
  ) {
    throw Object.assign(
      new Error('Invalid replacement dish ID.'),
      { code: 'INVALID_ARGUMENTS' }
    );
  }

  const row = cartRow(userId);
  const current = row ? JSON.parse(row.items_json) : [];
  let next = current;

  // Do not mix dishes from different restaurants.
  if (row?.restaurant_id && row.restaurant_id !== restaurant.id) {
    if (args.replace_cart !== true) {
      throw Object.assign(
        new Error(
          'Your cart contains items from another restaurant. Set replace_cart=true to switch restaurants.'
        ),
        { code: 'CART_RESTAURANT_MISMATCH' }
      );
    }

    next = [];
  }

  if (mode === 'set') {
    const existing = next.find(
      item => item.dish_id === dish.id
    );

    if (quantity === 0) {
      next = next.filter(
        item => item.dish_id !== dish.id
      );
    } else if (existing) {
      existing.quantity = quantity;
    } else {
      next.push({
        dish_id: dish.id,
        quantity
      });
    }

  } else if (mode === 'swap') {
    const replaceId = args.replace_dish_id;

    if (replaceId) {
      next = next.filter(
        item => item.dish_id !== replaceId
      );
    }

    const existing = next.find(
      item => item.dish_id === dish.id
    );

    if (existing) {
      existing.quantity += quantity;
    } else {
      next.push({
        dish_id: dish.id,
        quantity
      });
    }

  } else {
    const existing = next.find(
      item => item.dish_id === dish.id
    );

    if (existing) {
      existing.quantity += quantity;
    } else {
      next.push({
        dish_id: dish.id,
        quantity
      });
    }
  }

  // Validate final quantities, including accumulated quantities.
  next = next.filter(item => item.quantity > 0);

  if (
    next.some(
      item =>
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > 99
    )
  ) {
    throw Object.assign(
      new Error('Each dish quantity must be between 1 and 99.'),
      { code: 'INVALID_QUANTITY' }
    );
  }

  // Always obtain the actual price from the server catalogue.
  const overBudgetItem = next
    .map(item => getDish(item.dish_id))
    .find(
      item =>
        !item ||
        (profile.budget != null &&
          item.price > Number(profile.budget))
    );

  if (overBudgetItem) {
    throw Object.assign(
      new Error(
        `${overBudgetItem.name} exceeds your saved per-dish budget of ₹${profile.budget}.`
      ),
      { code: 'BUDGET_EXCEEDED' }
    );
  }

  writeCart(
    userId,
    next.length ? restaurant.id : null,
    next
  );

  return buildCart(userId);
}


export function viewCart(userId) { return buildCart(userId); }

export function previewOrder(userId) {
  const cart = buildCart(userId);
  if (!cart.items.length) throw Object.assign(new Error('Your cart is empty.'), { code: 'CART_EMPTY' });
  if (!cart.restaurant?.is_open) throw Object.assign(new Error('The restaurant is closed.'), { code: 'RESTAURANT_CLOSED' });
  if (cart.warnings.some((warning) => ['UNSAFE_ITEMS_IN_CART', 'RESTAURANT_CITY_MISMATCH'].includes(warning))) {
    throw Object.assign(new Error('The cart contains an item or restaurant that is not allowed by your profile.'), { code: 'CART_UNSAFE' });
  }
  if (cart.warnings.includes('BUDGET_EXCEEDED')) throw Object.assign(new Error('The cart is above your saved budget. Update your budget before checking out.'), { code: 'BUDGET_EXCEEDED' });
  const profile = getProfile(userId);
    const address = String(profile.address || '').trim();
  const genericAddress = `${profile.city}, India`;

  if (
    !address ||
    address.toLowerCase() === genericAddress.toLowerCase() ||
    address.length < 15
  ) {
    throw Object.assign(
      new Error('Please provide your complete delivery address, including house or flat number, street or locality, city and PIN code, before reviewing your order.'),
      { code: 'ADDRESS_REQUIRED' }
    );
  }

  const confirmationId = `twc_${crypto.randomBytes(18).toString('hex')}`;
  const snapshot = {
    restaurant_id: cart.restaurant.id, restaurant_name: cart.restaurant.name,
    items: cart.items.map(({ dish_id, quantity }) => ({ dish_id, quantity })),
    subtotal: cart.subtotal, total: cart.total, eta_minutes: cart.eta_minutes,
    address: profile.address || `${profile.city}, India`, city: profile.city,
    created_at: nowIso()
  };
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  db.prepare('INSERT INTO previews(confirmation_id,user_id,cart_hash,snapshot_json,expires_at) VALUES(?,?,?,?,?)')
    .run(confirmationId, userId, cartHash(userId, snapshot), JSON.stringify(snapshot), expiresAt);
  return { confirmation_id: confirmationId, expires_at: expiresAt, requires_confirmation: true,
    requires_second_confirmation: cart.total > 2000, ...snapshot,
    message: cart.total > 2000 ? 'Large order: a second explicit confirmation will be required after the first confirmation.' : 'Review this order and explicitly confirm before placing it.' };
}

export function placeOrder(userId, args = {}) {
  db.exec('BEGIN IMMEDIATE');

  try {
    const result = placeOrderInTransaction(userId, args);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {}

    throw error;
  }
}

function placeOrderInTransaction(userId, args = {}) {
  const confirmationId =
    typeof args.confirmation_id === 'string'
      ? args.confirmation_id.trim()
      : '';

  if (!confirmationId) {
    throw Object.assign(
      new Error('confirmation_id is required. Run preview_order first.'),
      { code: 'CONFIRMATION_REQUIRED' }
    );
  }
  const preview = db.prepare('SELECT * FROM previews WHERE confirmation_id = ? AND user_id = ?').get(confirmationId, userId);
  if (!preview) throw Object.assign(new Error('Confirmation not found. Preview the current cart again.'), { code: 'CONFIRMATION_INVALID' });
  if (preview.used_at) throw Object.assign(new Error('This confirmation has already been used.'), { code: 'CONFIRMATION_USED' });
  if (Date.parse(preview.expires_at) < Date.now()) throw Object.assign(new Error('This confirmation expired. Preview the cart again.'), { code: 'CONFIRMATION_EXPIRED' });
  const profile = getProfile(userId);
  const snapshot = JSON.parse(preview.snapshot_json);
  const current = buildCart(userId);
  const currentSnapshot = {
    restaurant_id: current.restaurant?.id,
    restaurant_name: current.restaurant?.name,
    items: current.items.map(({ dish_id, quantity }) => ({ dish_id, quantity })),
    subtotal: current.subtotal, total: current.total, eta_minutes: current.eta_minutes,
    address: profile.address || `${profile.city}, India`, city: profile.city,
    created_at: snapshot.created_at
  };
  if (cartHash(userId, currentSnapshot) !== preview.cart_hash) throw Object.assign(new Error('The cart or profile changed after preview. Preview the order again.'), { code: 'CART_CHANGED' });
  const blockingWarnings = current.warnings.filter((warning) => warning !== 'SECOND_CONFIRMATION_REQUIRED');
  if (blockingWarnings.length) throw Object.assign(new Error(`Cannot place order: ${blockingWarnings.join(', ')}`), { code: blockingWarnings[0] });
  if (profile.budget != null && current.items.some((item) => item.unit_price > Number(profile.budget))) throw Object.assign(new Error('An item exceeds your saved per-dish budget.'), { code: 'BUDGET_EXCEEDED' });

  if (snapshot.total > 2000) {
    if (!preview.second_confirmation_id) {
      const secondId = `tw2_${crypto.randomBytes(18).toString('hex')}`;
      const secondExpiry = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      db.prepare('UPDATE previews SET second_confirmation_id=?, second_confirmation_expires_at=? WHERE confirmation_id=?')
        .run(secondId, secondExpiry, confirmationId);
      return { placed: false, requires_second_confirmation: true, second_confirmation_id: secondId,
        expires_at: secondExpiry, total: snapshot.total,
        message: 'This order exceeds ₹2,000. Ask the user to confirm the large order separately, then call place_order with big_order_ack=true and the second_confirmation_id.' };
    }
    if (args.big_order_ack !== true || args.second_confirmation_id !== preview.second_confirmation_id) {
      throw Object.assign(new Error('A separate explicit large-order confirmation is required.'), { code: 'SECOND_CONFIRMATION_REQUIRED' });
    }
    if (Date.parse(preview.second_confirmation_expires_at) < Date.now()) throw Object.assign(new Error('Large-order confirmation expired. Preview again.'), { code: 'SECOND_CONFIRMATION_EXPIRED' });
  }

  const orderId = `TWO${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const createdAt = nowIso();
  db.prepare(`INSERT INTO orders(id,user_id,restaurant_id,status,items_json,total,eta_minutes,address_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(orderId, userId, snapshot.restaurant_id, 'PLACED', JSON.stringify(snapshot.items), snapshot.total,
    snapshot.eta_minutes, JSON.stringify({ city: snapshot.city, address: snapshot.address }), createdAt, createdAt);
  db.prepare('UPDATE previews SET used_at=? WHERE confirmation_id=?').run(createdAt, confirmationId);
  writeCart(userId, null, []);
  return { placed: true, order_id: orderId, status: 'PLACED', total: snapshot.total,
    eta_minutes: snapshot.eta_minutes, restaurant: snapshot.restaurant_name,
    items: snapshot.items, address: snapshot.address, created_at: createdAt,
    message: 'Order placed successfully.' };
}

function statusForOrder(order) {
  const elapsedSeconds = (Date.now() - Date.parse(order.created_at)) / 1000;
  const totalSeconds = Math.max(120, Number(order.eta_minutes) * 60);
  const progress = elapsedSeconds / totalSeconds;
  if (order.status === 'CANCELLED') return 'CANCELLED';
  if (progress >= 1) return 'DELIVERED';
  if (progress >= 0.65) return 'OUT_FOR_DELIVERY';
  if (progress >= 0.3) return 'PREPARING';
  if (progress >= 0.1) return 'ACCEPTED';
  return order.status || 'PLACED';
}

export function trackOrder(userId, orderId = null) {
  assertUser(userId);
  let row;
  if (orderId) row = db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').get(orderId, userId);
  else row = db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(userId);
  if (!row) return { found: false, message: 'No matching order was found for this account.' };
  const status = statusForOrder(row);
  if (status !== row.status && row.status !== 'CANCELLED') db.prepare('UPDATE orders SET status=?,updated_at=? WHERE id=?').run(status, nowIso(), row.id);
  return { found: true, order_id: row.id, status, total: row.total, eta_minutes: row.eta_minutes,
    restaurant: getRestaurant(row.restaurant_id)?.name || row.restaurant_id,
    items: JSON.parse(row.items_json), address: JSON.parse(row.address_json),
    created_at: row.created_at, updated_at: row.updated_at };
}

export function cancelOrder(userId, orderId = null) {
  const order = orderId ? db.prepare('SELECT * FROM orders WHERE id=? AND user_id=?').get(orderId, userId)
    : db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT 1').get(userId);
  if (!order) throw Object.assign(new Error('Order not found.'), { code: 'ORDER_NOT_FOUND' });
  const status = statusForOrder(order);
  if (!['PLACED', 'ACCEPTED'].includes(status)) throw Object.assign(new Error(`Order cannot be cancelled at status ${status}.`), { code: 'CANCELLATION_NOT_ALLOWED' });
  db.prepare('UPDATE orders SET status=?,cancelled_at=?,updated_at=? WHERE id=?').run('CANCELLED', nowIso(), nowIso(), order.id);
  return { cancelled: true, order_id: order.id, status: 'CANCELLED' };
}

export function listOrders(userId, limit = 10) {
  const rows = db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT ?').all(userId, Math.min(50, Math.max(1, Number(limit) || 10)));
  return rows.map((row) => trackOrder(userId, row.id));
}

export function updateProfile(userId, patch = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Object.assign(new Error('Invalid profile data.'), {
      code: 'INVALID_PROFILE'
    });
  }

  const current = getProfile(userId);
  const allowedKeys = [
    'diet', 'allergens', 'city', 'budget',
    'address', 'lat', 'lng'
  ];

  const cleanPatch = {};

  for (const key of allowedKeys) {
    if (Object.hasOwn(patch, key)) {
      cleanPatch[key] = patch[key];
    }
  }

  const next = validateProfile({
    ...current,
    ...cleanPatch
  });

  db.prepare('UPDATE users SET profile_json=? WHERE id=?')
    .run(JSON.stringify(next), userId);

  invalidatePreviews(userId);

  return next;
}

export const commerceInternals = { buildCart, cartHash, safeForProfile, dishEta, statusForOrder };

export function clearCart(userId) {
  writeCart(userId, null, []);
  return buildCart(userId);
}
