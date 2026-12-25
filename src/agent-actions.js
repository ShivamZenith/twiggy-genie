import { normalizeText } from './guardrails.js';

const QUANTITY_WORDS = {
  one: 1, single: 1, ek: 1,
  two: 2, double: 2, do: 2,
  three: 3, teen: 3,
  four: 4, char: 4,
  five: 5, paanch: 5,
  six: 6, chhe: 6,
  seven: 7, eight: 8, nine: 9, ten: 10
};

function requestedQuantity(text) {
  const normalized = normalizeText(text);
  const editLanguage = /\b(make|change|set|update|adjust|keep|quantity|qty|kar do|kar dena)\b/.test(normalized);
  if (!editLanguage) return null;

  const tokens = [...normalized.matchAll(/\b(one|single|two|double|three|four|five|six|seven|eight|nine|ten|ek|do|teen|char|paanch|chhe|\d{1,2})\b/g)];
  if (!tokens.length) return null;
  const token = tokens[tokens.length - 1][1];
  const quantity = QUANTITY_WORDS[token] ?? Number(token);
  return Number.isInteger(quantity) && quantity >= 0 && quantity <= 99 ? quantity : null;
}

function itemMatchesText(item, normalizedText) {
  const name = normalizeText(item.name || '');
  if (name && normalizedText.includes(name)) return true;
  const ignored = new Set(['the', 'and', 'with', 'for', 'from', 'something', 'please']);
  const words = name.split(/\s+/).filter((word) => word.length >= 3 && !ignored.has(word));
  return words.some((word) => normalizedText.split(/\s+/).includes(word));
}

function selectCartItem(cart, text) {
  const items = Array.isArray(cart?.items) ? cart.items : [];
  const normalizedText = normalizeText(text);
  const matches = items.filter((item) => itemMatchesText(item, normalizedText));
  if (matches.length === 1) return { item: matches[0] };
  if (matches.length > 1) return { ambiguous: true, items: matches };
  if (items.length === 1) return { item: items[0] };
  return { ambiguous: items.length > 1, items };
}

function cartClarification(items, quantity = null) {
  const choices = items.map((item) => `${item.quantity} × ${item.name}`).join(', ');

  if (choices) {
    return `Which cart item should I change? Your cart has: ${choices}.`;
  }

  return quantity !== null
    ? `Your cart is empty. Which dish would you like me to add with quantity ${quantity}?`
    : 'Your cart is empty. Which dish would you like me to add first?';
}

function isLessSpicyRequest(text) {
  return /\b(less spicy|milder|less hot|not so spicy|kam teekha|kam spicy|less masala)\b/.test(normalizeText(text));
}

function isSwapRequest(text) {
  const normalized = normalizeText(text);
  return /\b(swap|replace|instead of|change)\b/.test(normalized) || isLessSpicyRequest(text);
}

/**
 * Handles conversational cart edits through the same commerce tool dispatcher
 * used by Genie and the remote MCP endpoint. Returns null when the message is
 * not a cart-edit request.
 */
export async function handleCartEdit(userId, text, callTool) {
  const quantity = requestedQuantity(text);
  const swap = isSwapRequest(text);
  if (quantity === null && !swap) return null;

  const cart = await callTool('view_cart', {});
  if (cart?.error) return { text: `I couldn't read your cart: ${cart.error.message}` };
  const items = Array.isArray(cart?.items) ? cart.items : [];
  if (!items.length) return { text: cartClarification(items, quantity) };

  const selected = selectCartItem(cart, text);
  if (!selected.item) return { text: cartClarification(selected.items || items) };
  const item = selected.item;
  const currentQuantity = Number(item.quantity ?? item.qty ?? 1);

  if (quantity !== null) {
    const result = await callTool('add_to_cart', {
      dish_id: item.dish_id,
      quantity,
      mode: 'set'
    });
    if (result?.error) return { text: `I couldn't update ${item.name}: ${result.error.message}` };
    if (quantity === 0) return { text: `Removed ${item.name} from your cart. Your updated cart total is ₹${result.total}.` };
    return { text: `Done. I set ${item.name} to quantity ${quantity}. Your updated cart total is ₹${result.total}.` };
  }

  if (!isSwapRequest(text)) return null;
  if (!isLessSpicyRequest(text)) {
    return { text: `What kind of replacement would you prefer for ${item.name}? For example, ask me for something less spicy.` };
  }

  const restaurantId = cart.restaurant?.id || cart.restaurant_id;
  if (!restaurantId) return { text: 'I could not identify the restaurant for this cart. Your cart has not been changed.' };

  const menu = await callTool('get_menu', { restaurant_id: restaurantId });
  if (menu?.error) return { text: `I couldn't check the menu: ${menu.error.message}` };
  const oldDish = (menu.dishes || []).find((dish) => dish.id === item.dish_id);
  if (!oldDish) return { text: `I couldn't verify ${item.name} on the current menu. Your cart has not been changed.` };

  const alternatives = (menu.dishes || [])
    .filter((dish) => dish.id !== oldDish.id)
    .filter((dish) => dish.allowed_for_you === true)
    .filter((dish) => Number(dish.spice_level) < Number(oldDish.spice_level))
    .sort((a, b) => {
      const sameType = Number(b.veg_type === oldDish.veg_type) - Number(a.veg_type === oldDish.veg_type);
      if (sameType) return sameType;
      const spiceDifference = Number(b.spice_level) - Number(a.spice_level);
      if (spiceDifference) return spiceDifference;
      const priceDifference = Math.abs(Number(a.price) - Number(oldDish.price)) - Math.abs(Number(b.price) - Number(oldDish.price));
      if (priceDifference) return priceDifference;
      return Number(b.rating || 0) - Number(a.rating || 0);
    });

  const replacement = alternatives[0];
  if (!replacement) {
    return { text: `I couldn't find a safe, less-spicy alternative at ${cart.restaurant?.name || 'this restaurant'}. Your existing ${item.name} is still in the cart.` };
  }

  const result = await callTool('add_to_cart', {
    dish_id: replacement.id,
    quantity: currentQuantity,
    mode: 'swap',
    replace_dish_id: item.dish_id
  });
  if (result?.error) return { text: `I found ${replacement.name}, but the swap failed: ${result.error.message}. Your cart has not been changed.` };

  return {
    text: `I replaced ${currentQuantity} × ${item.name} with ${currentQuantity} × ${replacement.name}. Its spice level is ${replacement.spice_level}, lower than ${oldDish.spice_level}. Your updated cart total is ₹${result.total}. Please review the cart before checkout.`
  };
}
