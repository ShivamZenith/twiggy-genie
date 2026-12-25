import crypto from 'node:crypto';
import { db } from './db.js';

const isProduction = process.env.NODE_ENV === 'production';

const JWT_SECRET = process.env.JWT_SECRET ||
  (isProduction ? '' : 'local-development-secret-do-not-use-in-production');

if (isProduction && JWT_SECRET.length < 32) {
  throw new Error(
    'Production requires JWT_SECRET to contain at least 32 characters. Refusing to start.'
  );
}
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
const ALLOWED_DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'];

const ALLOWED_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune'
];

export function validateProfile(profile = {}) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    throw new Error('Invalid profile data.');
  }

  const result = { ...DEFAULT_PROFILE };

  if (profile.diet !== undefined) {
    if (!ALLOWED_DIETS.includes(profile.diet)) {
      throw new Error('Invalid food preference.');
    }
    result.diet = profile.diet;
  }

  if (profile.city !== undefined) {
    if (!ALLOWED_CITIES.includes(profile.city)) {
      throw new Error('Invalid delivery city.');
    }
    result.city = profile.city;
    if (profile.address === undefined) {
    result.address = `${result.city}, India`;
    }
  }

  if (profile.allergens !== undefined) {
    if (
      !Array.isArray(profile.allergens) ||
      profile.allergens.length > 20 ||
      profile.allergens.some(
        item => typeof item !== 'string' || !item.trim() || item.length > 40
      )
    ) {
      throw new Error('Invalid allergy information.');
    }

    result.allergens = [...new Set(
      profile.allergens.map(item => item.trim().toLowerCase())
    )];
  }

  if (profile.budget !== undefined) {
    const budget = Number(profile.budget);

    if (!Number.isFinite(budget) || budget < 1 || budget > 10000) {
      throw new Error('Budget must be between 1 and 10,000.');
    }

    result.budget = budget;
  }

  if (profile.address !== undefined) {
    if (
      typeof profile.address !== 'string' ||
      !profile.address.trim() ||
      profile.address.length > 200
    ) {
      throw new Error('Invalid delivery address.');
    }

    result.address = profile.address.trim();
  }

  for (const key of ['lat', 'lng']) {
    if (profile[key] !== undefined) {
      const value = Number(profile[key]);
      const min = key === 'lat' ? -90 : -180;
      const max = key === 'lat' ? 90 : 180;

      if (!Number.isFinite(value) || value < min || value > max) {
        throw new Error(`Invalid ${key} coordinate.`);
      }

      result[key] = value;
    }
  }

  return result;
}

function verifyPassword(password, encoded) {
  const [scheme, salt, expected] = String(encoded || '').split('$');
  if (scheme !== 'scrypt' || !salt || !expected) return false;
  return safeEqual(hashPassword(password, salt).split('$')[2], expected);
}
export function consumeRateLimit(key, maxHits, windowMs, blockMs = windowMs) {
  const now = Date.now();

  db.exec('BEGIN IMMEDIATE');

  try {
    const row = db.prepare(
      'SELECT hits, window_started_at, blocked_until FROM rate_limits WHERE bucket_key=?'
    ).get(key);

    // Still locked?
    if (row?.blocked_until > now) {
      const retryAfter = Math.max(
        1,
        Math.ceil((row.blocked_until - now) / 1000)
      );

      db.exec('COMMIT');
      return { allowed: false, retryAfter };
    }

    // Start a new rate-limit window.
    if (!row || now - row.window_started_at >= windowMs) {
      db.prepare(`
        INSERT INTO rate_limits(bucket_key, hits, window_started_at, blocked_until)
        VALUES(?, 1, ?, 0)
        ON CONFLICT(bucket_key) DO UPDATE SET
          hits=1,
          window_started_at=excluded.window_started_at,
          blocked_until=0
      `).run(key, now);

      db.exec('COMMIT');
      return { allowed: true, retryAfter: 0 };
    }

    // Lock when the limit is reached.
    if (row.hits >= maxHits) {
      const blockedUntil = now + blockMs;

      db.prepare(
        'UPDATE rate_limits SET blocked_until=? WHERE bucket_key=?'
      ).run(blockedUntil, key);

      db.exec('COMMIT');

      return {
        allowed: false,
        retryAfter: Math.max(1, Math.ceil(blockMs / 1000))
      };
    }

    db.prepare(
      'UPDATE rate_limits SET hits=hits+1 WHERE bucket_key=?'
    ).run(key);

    db.exec('COMMIT');
    return { allowed: true, retryAfter: 0 };

  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {}

    throw error;
  }
}

export function createUser({ email = null, password = null, profile = {} }) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const merged = validateProfile(profile);
  const passHash = password ? hashPassword(password) : null;
  db.prepare('INSERT INTO users(id,email,password_hash,profile_json,created_at) VALUES(?,?,?,?,?)')
    .run(id, email ? String(email).toLowerCase().trim() : null, passHash, JSON.stringify(merged), now);
  db.prepare('INSERT INTO carts(user_id,restaurant_id,items_json,updated_at) VALUES(?,?,?,?)')
    .run(id, null, '[]', now);
  return { id, email, profile: merged };
}

export function issueToken(userId, expiresIn = '1d') {
  const requestedTtl = typeof expiresIn === 'number'
    ? expiresIn
    : expiresIn === '30d'
      ? 30 * 86400
      : 86400;

  const ttl = Math.max(60, Math.min(requestedTtl, 86400));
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
  const validProfile = validateProfile(profile);
  const user = createUser({ profile: validProfile });

  return {
    token: issueToken(user.id),
    user_id: user.id,
    user: { id: user.id, profile: user.profile },
    expires_in: '24h'
  };
}

export function profileDefaults() { return { ...DEFAULT_PROFILE }; }
