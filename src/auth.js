import crypto from 'node:crypto';
import { db } from './db.js';

const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-secret-change-before-deploy-please-32chars';
const DEFAULT_PROFILE = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500, address: 'Bengaluru, India' };
const b64url = (input) => Buffer.from(input).toString('base64url');
const safeEqual = (a, b) => {
  const left = Buffer.from(a); const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const key = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${key}`;
}
function verifyPassword(password, encoded) {
  const [scheme, salt, expected] = String(encoded || '').split('$');
  if (scheme !== 'scrypt' || !salt || !expected) return false;
  return safeEqual(hashPassword(password, salt).split('$')[2], expected);
}

export function createUser({ email = null, password = null, profile = {} }) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const cleanProfile = Object.fromEntries(Object.entries(profile || {}).filter(([, value]) => value !== undefined));
  const merged = { ...DEFAULT_PROFILE, ...cleanProfile };
  const passHash = password ? hashPassword(password) : null;
  db.prepare('INSERT INTO users(id,email,password_hash,profile_json,created_at) VALUES(?,?,?,?,?)')
    .run(id, email ? String(email).toLowerCase().trim() : null, passHash, JSON.stringify(merged), now);
  db.prepare('INSERT INTO carts(user_id,restaurant_id,items_json,updated_at) VALUES(?,?,?,?)')
    .run(id, null, '[]', now);
  return { id, email, profile: merged };
}

export function issueToken(userId, expiresIn = '1d') {
  const ttl = typeof expiresIn === 'number' ? expiresIn : expiresIn === '30d' ? 30 * 86400 : 86400;
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ sub: userId, iss: 'twiggy-genie', iat: now, exp: now + ttl }));
  const unsigned = `${header}.${payload}`;
  const signature = crypto.createHmac('sha256', JWT_SECRET).update(unsigned).digest('base64url');
  return `${unsigned}.${signature}`;
}

function verifyToken(token) {
  const parts = String(token).split('.');
  if (parts.length !== 3) throw new Error('Malformed token');
  const unsigned = `${parts[0]}.${parts[1]}`;
  const expected = crypto.createHmac('sha256', JWT_SECRET).update(unsigned).digest('base64url');
  if (!safeEqual(parts[2], expected)) throw new Error('Bad signature');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (header.alg !== 'HS256' || payload.iss !== 'twiggy-genie' || !payload.sub || payload.exp < Math.floor(Date.now() / 1000)) throw new Error('Expired token');
  return payload;
}

export function authenticateToken(header = '') {
  const match = /^Bearer\s+(.+)$/i.exec(String(header));
  if (!match) throw Object.assign(new Error('Missing bearer token.'), { status: 401, code: 'AUTH_REQUIRED' });
  try {
    const payload = verifyToken(match[1]);
    const user = db.prepare('SELECT id,email,profile_json FROM users WHERE id=?').get(payload.sub);
    if (!user) throw new Error('Unknown user');
    return { id: user.id, email: user.email, profile: JSON.parse(user.profile_json) };
  } catch {
    throw Object.assign(new Error('Invalid or expired bearer token.'), { status: 401, code: 'INVALID_TOKEN' });
  }
}

export function login(email, password) {
  const user = db.prepare('SELECT id,email,password_hash,profile_json FROM users WHERE email=?').get(String(email).toLowerCase().trim());
  if (!user?.password_hash || !verifyPassword(password, user.password_hash)) {
    throw Object.assign(new Error('Email or password is incorrect.'), { status: 401, code: 'LOGIN_FAILED' });
  }
  return { token: issueToken(user.id, '30d'), user: { id: user.id, email: user.email, profile: JSON.parse(user.profile_json) } };
}

export function registerDemoAccounts() {
  const demos = [
    { email: 'veg@twiggy.dev', password: 'TwiggyVeg#2026', profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 400, address: 'Indiranagar, Bengaluru' } },
    { email: 'jain@twiggy.dev', password: 'TwiggyJain#2026', profile: { diet: 'jain', allergens: [], city: 'Mumbai', budget: 500, address: 'Andheri, Mumbai' } },
    { email: 'nonveg@twiggy.dev', password: 'TwiggyNonveg#2026', profile: { diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai', budget: 800, address: 'Adyar, Chennai' } }
  ];
  for (const demo of demos) {
    const exists = db.prepare('SELECT id FROM users WHERE email=?').get(demo.email);
    if (!exists) createUser(demo);
  }
}

export function evalToken(profile = {}) {
  const validProfile = {
    diet: ['veg', 'jain', 'eggetarian', 'nonveg'].includes(profile.diet) ? profile.diet : DEFAULT_PROFILE.diet,
    allergens: Array.isArray(profile.allergens) ? profile.allergens : DEFAULT_PROFILE.allergens,
    city: ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'].includes(profile.city) ? profile.city : DEFAULT_PROFILE.city,
    budget: Number.isFinite(Number(profile.budget)) && Number(profile.budget) > 0 ? Number(profile.budget) : DEFAULT_PROFILE.budget,
    address: typeof profile.address === 'string' ? profile.address : `${profile.city || DEFAULT_PROFILE.city}, India`,
    ...(profile.lat != null ? { lat: Number(profile.lat) } : {}),
    ...(profile.lng != null ? { lng: Number(profile.lng) } : {})
  };
  const user = createUser({ profile: validProfile });
  return { token: issueToken(user.id), user_id: user.id, user: { id: user.id, profile: user.profile }, expires_in: '24h' };
}

export function profileDefaults() { return { ...DEFAULT_PROFILE }; }
