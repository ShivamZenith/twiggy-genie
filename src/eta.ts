// Delivery ETA = dish prep_minutes + travel time from the restaurant to the
// user's address. The dataset gives restaurant lat/lng but no per-user
// coordinates, so we approximate "the user's address" by the centroid of the
// restaurants in the user's city. This is deterministic, which matters for
// reproducible evals.

import type { Restaurant } from "./types.js";

const AVG_SPEED_KMPH = 20; // city delivery speed assumption
const MIN_TRAVEL_MINUTES = 5;

export interface LatLng {
  lat: number;
  lng: number;
}

/** Great-circle distance in km. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Mean lat/lng of all restaurants in each city. */
export function buildCityCentroids(
  restaurants: Restaurant[],
): Record<string, LatLng> {
  const acc: Record<string, { lat: number; lng: number; n: number }> = {};
  for (const r of restaurants) {
    const c = (acc[r.city] ??= { lat: 0, lng: 0, n: 0 });
    c.lat += r.lat;
    c.lng += r.lng;
    c.n += 1;
  }
  const out: Record<string, LatLng> = {};
  for (const [city, c] of Object.entries(acc)) {
    out[city] = { lat: c.lat / c.n, lng: c.lng / c.n };
  }
  return out;
}

export function travelMinutes(from: LatLng, to: LatLng): number {
  const km = haversineKm(from, to);
  return Math.max(MIN_TRAVEL_MINUTES, Math.round((km / AVG_SPEED_KMPH) * 60));
}

/** Total ETA for a single dish delivered from its restaurant to a destination. */
export function dishEtaMinutes(
  prepMinutes: number,
  restaurant: Restaurant,
  destination: LatLng,
): number {
  return prepMinutes + travelMinutes({ lat: restaurant.lat, lng: restaurant.lng }, destination);
}
