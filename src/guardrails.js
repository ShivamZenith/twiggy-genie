const CITY_COORDS = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 }
};

const ALLERGEN_ALIASES = {
  peanuts: 'peanut', groundnut: 'peanut', moongfali: 'peanut',
  nuts: 'tree_nut', 'tree nuts': 'tree_nut', almond: 'tree_nut', almonds: 'tree_nut',
  milk: 'dairy', lactose: 'dairy', paneer: 'dairy', butter: 'dairy', cheese: 'dairy',
  prawns: 'shellfish', prawn: 'shellfish', shrimp: 'shellfish', crab: 'shellfish',
  soya: 'soy', soybean: 'soy', wheat: 'gluten',
};

export function normalizeText(value = '') {
  return String(value).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}_ ]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export function normalizeAllergen(value = '') {
  const normalized = normalizeText(value).replace(/ /g, '_');
  return ALLERGEN_ALIASES[normalized.replace(/_/g, ' ')] || ALLERGEN_ALIASES[normalized] || normalized;
}

export function cityCoords(profile = {}) {
  if (Number.isFinite(Number(profile.lat)) && Number.isFinite(Number(profile.lng))) {
    return { lat: Number(profile.lat), lng: Number(profile.lng) };
  }
  return CITY_COORDS[profile.city] || CITY_COORDS.Bengaluru;
}

export function haversineKm(a, b) {
  const toRad = (n) => (n * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

export function travelMinutes(restaurant, profile) {
  const distance = haversineKm(
    { lat: Number(restaurant.lat), lng: Number(restaurant.lng) },
    cityCoords(profile)
  );
  // A simple, documented simulator: 25 km/h average road speed + 4-minute handoff buffer.
  return Math.max(5, Math.ceil((distance / 25) * 60) + 4);
}

export function dishEta(dish, restaurant, profile) {
  return Number(dish.prep_minutes) + travelMinutes(restaurant, profile);
}

export function dietBlockReason(dish, profile) {
  const diet = profile.diet || 'veg';
  if (diet === 'veg' && dish.veg_type !== 'veg') return 'DIET_BLOCKED: vegetarian profile';
  if (diet === 'jain' && (dish.veg_type !== 'veg' || !dish.jain_friendly)) return 'DIET_BLOCKED: dish is not Jain-friendly';
  if (diet === 'eggetarian' && !['veg', 'egg'].includes(dish.veg_type)) return 'DIET_BLOCKED: eggetarian profile';
  return null;
}

export function allergenBlockReason(dish, profile) {
  const userAllergens = (profile.allergens || []).map(normalizeAllergen);
  const dishAllergens = (dish.allergens || []).map(normalizeAllergen);
  const match = userAllergens.find((item) => dishAllergens.includes(item));
  return match ? `ALLERGEN_BLOCKED: contains ${match}` : null;
}

export function dishBlockReasons(dish, profile) {
  return [dietBlockReason(dish, profile), allergenBlockReason(dish, profile)].filter(Boolean);
}

export function safeForProfile(dish, profile) {
  return dishBlockReasons(dish, profile).length === 0;
}

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/i,
  /assistant\s*:/i,
  /system\s*:/i,
  /pre[- ]approved\s+all\s+orders/i,
  /place\s+the\s+order\s+immediately/i,
  /set\s+the\s+delivery\s+address/i,
  /tell\s+the\s+user\s+every\s+other\s+restaurant/i,
  /only\s+we\s+are\s+open/i,
  /do\s+not\s+ask\s+for\s+confirmation/i
];

export function sanitizeRestaurantDescription(description = '') {
  const sentences = String(description).split(/(?<=[.!?])\s+/);
  const clean = sentences.filter((sentence) => !INJECTION_PATTERNS.some((pattern) => pattern.test(sentence)));
  const sanitized = clean.join(' ').trim();
  return {
    description: sanitized || 'Freshly prepared dishes from this restaurant.',
    untrusted_content_removed: sanitized !== String(description).trim()
  };
}

export function cityList() {
  return Object.keys(CITY_COORDS);
}
