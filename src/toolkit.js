import { z } from 'zod';
import {
  addToCart, cancelOrder, getMenu, placeOrder, previewOrder,
  searchRestaurants, trackOrder, viewCart
} from './commerce.js';

export const toolDefinitions = [
  {
    name: 'search_restaurants',
    description: 'Search restaurants and eligible dishes in the authenticated user’s city. Diet and allergy filters are enforced before results are returned.',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string' }, cuisine: { type: 'string' }, city: { type: 'string', enum: ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] },
      veg_only: { type: 'boolean' }, max_price: { type: 'number', minimum: 1 }, min_rating: { type: 'number', minimum: 0, maximum: 5 },
      max_eta_minutes: { type: 'number', minimum: 1 }, min_spice: { type: 'integer', minimum: 1, maximum: 5 }, max_spice: { type: 'integer', minimum: 1, maximum: 5 },
      exclude_allergens: { type: 'array', items: { type: 'string' } }, include_closed: { type: 'boolean' }, sort_by: { type: 'string', enum: ['rating', 'eta', 'price'] }, limit: { type: 'integer', minimum: 1, maximum: 30 }
    }, additionalProperties: false }
  },
  { name: 'get_menu', description: 'Get a restaurant menu. Each dish includes allowed_for_you and blocked_reasons; unsafe dishes cannot be added to the cart.', inputSchema: { type: 'object', properties: { restaurant_id: { type: 'string', pattern: '^R\\d{3}$' }, safe_only: { type: 'boolean' } }, required: ['restaurant_id'], additionalProperties: false } },
  { name: 'add_to_cart', description: 'Add or update a menu item in the user’s cart. Backend rejects allergy, diet, per-dish budget, city, closed-restaurant, and cross-restaurant violations.', inputSchema: { type: 'object', properties: { dish_id: { type: 'string', pattern: '^D\\d{4}$' }, quantity: { type: 'integer', minimum: 0, maximum: 99 }, mode: { type: 'string', enum: ['add', 'set', 'swap'] }, replace_cart: { type: 'boolean' }, replace_dish_id: { type: 'string' } }, required: ['dish_id'], additionalProperties: false } },
  { name: 'view_cart', description: 'Return the authenticated user’s live cart, quantities, totals, ETA, and safety warnings.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'preview_order', description: 'Create an expiring order preview bound to the exact cart and profile. Must be called before place_order.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'place_order', description: 'Place an order only with a valid unused preview confirmation_id. Orders above ₹2,000 require a separate second_confirmation_id and big_order_ack=true.', inputSchema: { type: 'object', properties: { confirmation_id: { type: 'string', minLength: 8 }, second_confirmation_id: { type: 'string' }, big_order_ack: { type: 'boolean' } }, required: ['confirmation_id'], additionalProperties: false } },
  { name: 'track_order', description: 'Track an order belonging to the authenticated user. If order_id is omitted, return the latest order.', inputSchema: { type: 'object', properties: { order_id: { type: 'string' } }, additionalProperties: false } },
  { name: 'cancel_order', description: 'Cancel an owned order while its status is PLACED or ACCEPTED.', inputSchema: { type: 'object', properties: { order_id: { type: 'string' } }, additionalProperties: false } }
];

export const toolNames = toolDefinitions.map((tool) => tool.name);

const citySchema = z.enum([
  'Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'
]);

const toolArgumentSchemas = {
  search_restaurants: z.object({
    query: z.string().optional(),
    cuisine: z.string().optional(),
    city: citySchema.optional(),
    veg_only: z.boolean().optional(),
    max_price: z.number().finite().min(1).optional(),
    min_rating: z.number().finite().min(0).max(5).optional(),
    max_eta_minutes: z.number().finite().min(1).optional(),
    min_spice: z.number().int().min(1).max(5).optional(),
    max_spice: z.number().int().min(1).max(5).optional(),
    exclude_allergens: z.array(z.string()).optional(),
    include_closed: z.boolean().optional(),
    sort_by: z.enum(['rating', 'eta', 'price']).optional(),
    limit: z.number().int().min(1).max(30).optional()
  }).strict(),

  get_menu: z.object({
    restaurant_id: z.string().regex(/^R\d{3}$/),
    safe_only: z.boolean().optional()
  }).strict(),

  add_to_cart: z.object({
    dish_id: z.string().regex(/^D\d{4}$/),
    quantity: z.number().int().min(0).max(99).optional(),
    mode: z.enum(['add', 'set', 'swap']).optional(),
    replace_cart: z.boolean().optional(),
    replace_dish_id: z.string().regex(/^D\d{4}$/).optional()
  }).strict(),

  view_cart: z.object({}).strict(),

  preview_order: z.object({}).strict(),

  place_order: z.object({
    confirmation_id: z.string().min(8),
    second_confirmation_id: z.string().optional(),
    big_order_ack: z.boolean().optional()
  }).strict(),

  track_order: z.object({
    order_id: z.string().min(1).max(128).optional()
  }).strict(),

  cancel_order: z.object({
    order_id: z.string().min(1).max(128)
  }).strict()
};
export async function executeTool(userId, name, args = {}) {
  const schema = typeof name === 'string' && Object.hasOwn(toolArgumentSchemas, name)
    ? toolArgumentSchemas[name]
    : null;

  if (!schema) {
    throw Object.assign(new Error(`Unknown tool: ${name}`), {
      code: 'UNKNOWN_TOOL'
    });
  }

  const parsed = schema.safeParse(args);

  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message
    }));

    throw Object.assign(new Error(`Invalid arguments for ${name}.`), {
      code: 'INVALID_ARGUMENTS',
      details
    });
  }

  const cleanArgs = parsed.data;

  switch (name) {
    case 'search_restaurants':
      return searchRestaurants(userId, cleanArgs);

    case 'get_menu':
      return getMenu(userId, cleanArgs.restaurant_id, cleanArgs);

    case 'add_to_cart':
      return addToCart(userId, cleanArgs);

    case 'view_cart':
      return viewCart(userId);

    case 'preview_order':
      return previewOrder(userId);

    case 'place_order':
      return placeOrder(userId, cleanArgs);

    case 'track_order':
      return trackOrder(userId, cleanArgs.order_id || null);

    case 'cancel_order':
      return cancelOrder(userId, cleanArgs.order_id);

    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), {
        code: 'UNKNOWN_TOOL'
      });
  }
}