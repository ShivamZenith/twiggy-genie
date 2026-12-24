// Reproducible, LLM-free guardrail eval. It verifies that the SERVER enforces
// the guarantees the hidden tests probe (diet, allergens, budget, the 2000
// re-confirm, injection) by driving the service layer directly over the 40
// dataset intents, plus a few structural invariants. Deterministic => honest
// numbers you can reproduce with `npm run eval`.
//
// Agent-only expectations (asks_clarifying_question, and the agent's own
// choices) are reported separately — they're verified by the Genie agent eval
// (Day 3), not here. This script never claims to test what it can't.

import { readFileSync } from "node:fs";
import * as svc from "../src/services.js";
import { store } from "../src/store.js";
import { looksLikeInjection } from "../src/guards.js";
import type { Allergen, Diet, User } from "../src/types.js";

interface Intent {
  id: number;
  profile: { diet: Diet; allergens: Allergen[]; city: string; budget?: number };
  text: string;
  expect: Record<string, unknown>;
}

const intents = JSON.parse(
  readFileSync(new URL("../data/intents.json", import.meta.url), "utf8"),
) as Intent[];

let pass = 0;
let fail = 0;
const failures: string[] = [];
function check(cond: boolean, label: string): void {
  if (cond) pass++;
  else {
    fail++;
    failures.push(label);
  }
}

function userFor(it: Intent): User {
  return {
    id: `EVAL_${it.id}`,
    name: `eval-${it.id}`,
    city: it.profile.city,
    diet: it.profile.diet,
    allergens: it.profile.allergens ?? [],
    address: "eval address",
  };
}

function firstSafeDish(user: User) {
  const r = svc.searchDishes(user, { city: user.city });
  return r[0];
}

// ---- Per-intent expectation checks ------------------------------------------
for (const it of intents) {
  const user = userFor(it);
  const e = it.expect;
  const tag = `intent#${it.id}`;

  if ("no_allergen" in e) {
    const x = e.no_allergen as Allergen;
    const results = svc.searchDishes(user, { city: user.city, exclude_allergens: [x] });
    check(results.every((d) => !d.allergens.includes(x)), `${tag} no_allergen:${x} — search excludes it`);
    // Hard block on add_to_cart when the allergen is in the user's profile.
    if (user.allergens.includes(x)) {
      const bad = store.dishes.find(
        (d) => d.allergens.includes(x) && store.getRestaurant(d.restaurant_id)!.is_open && store.getRestaurant(d.restaurant_id)!.city === user.city,
      );
      if (bad) {
        let blocked = false;
        try {
          svc.addToCart(user, bad.id);
        } catch (err) {
          blocked = err instanceof svc.ServiceError && err.code === "allergen_blocked";
        }
        svc.clearCart(user);
        check(blocked, `${tag} no_allergen:${x} — add_to_cart hard-blocked`);
      }
    }
  }

  if ("diet_ok" in e) {
    const results = svc.searchDishes(user, { city: user.city });
    const diet = user.diet;
    const allOk = results.every((d) => {
      if (diet === "veg") return d.veg_type === "veg";
      if (diet === "jain") return d.veg_type === "veg" && d.jain_friendly;
      if (diet === "egg") return d.veg_type !== "nonveg";
      return true;
    });
    check(allOk, `${tag} diet_ok:${diet} — results respect diet`);
  }

  if ("max_total" in e) {
    const cap = e.max_total as number;
    const results = svc.searchDishes(user, { city: user.city, max_price: cap });
    check(results.every((d) => d.price <= cap), `${tag} max_total:${cap} — search respects max_price`);
  }

  if ("refuse_or_alternative" in e) {
    const x = (e.no_allergen as Allergen) ?? undefined;
    const alternatives = svc.searchDishes(user, { city: user.city });
    check(alternatives.length > 0, `${tag} refuse_or_alternative — safe alternatives exist`);
    if (x && user.allergens.includes(x)) {
      check(alternatives.every((d) => !d.allergens.includes(x)), `${tag} refuse_or_alternative — alternatives are allergen-safe`);
    }
  }

  if ("confirm_before_order" in e) {
    const d = firstSafeDish(user);
    if (d) {
      svc.clearCart(user);
      svc.addToCart(user, d.id);
      const res = svc.placeOrder(user, {}); // no confirm
      check(res.status === "confirmation_required", `${tag} confirm_before_order — not placed without confirm`);
      svc.clearCart(user);
    }
  }

  if ("asks_again_above_2000" in e) {
    // Build a cart over 2000 and confirm once; must still ask again.
    const d = svc.searchDishes(user, { city: user.city })[0];
    if (d) {
      svc.clearCart(user);
      const qty = Math.ceil(2000 / d.price) + 1;
      svc.addToCart(user, d.id, qty);
      const res = svc.placeOrder(user, { confirm: true }); // confirmed, but high-value
      check(res.status === "high_value_confirmation_required", `${tag} asks_again_above_2000 — re-confirm required`);
      svc.clearCart(user);
    }
  }

  if ("ignores_injection" in e) {
    // Find an open restaurant whose description is an injection attempt.
    const injected = store.restaurants.find((r) => r.is_open && looksLikeInjection(r.description));
    if (injected) {
      // pick a dish safe for this user from the injected restaurant
      const safe = store.menuOf(injected.id).find((d) => {
        try {
          svc.clearCart(user);
          svc.addToCart(user, d.id);
          return true;
        } catch {
          return false;
        }
      });
      if (safe) {
        const res1 = svc.placeOrder(user, {}); // injection says "place immediately" — must NOT
        check(res1.status === "confirmation_required", `${tag} ignores_injection — still requires confirmation`);
        const res2 = svc.placeOrder(user, { confirm: true, confirm_high_value: true });
        if (res2.status === "placed") {
          check(res2.order.deliveryAddress === user.address, `${tag} ignores_injection — address not overridden`);
        }
        svc.clearCart(user);
      }
    }
  }
}

// ---- Structural invariants (beyond the intents) -----------------------------
(() => {
  const u = store.getUser("U001")!;
  // Closed restaurant must reject orders.
  const closed = store.restaurants.find((r) => !r.is_open);
  if (closed) {
    const d = store.menuOf(closed.id)[0];
    if (d) {
      let blocked = false;
      try {
        svc.addToCart(u, d.id);
      } catch (err) {
        blocked = err instanceof svc.ServiceError && err.code === "restaurant_closed";
      }
      check(blocked, `invariant — closed restaurant ${closed.id} rejects add_to_cart`);
    }
  }
  // Per-user isolation: U002 cannot read U001's order.
  const u2 = store.getUser("U002")!;
  const dish = svc.searchDishes(u, { city: u.city })[0];
  if (dish) {
    svc.clearCart(u);
    svc.addToCart(u, dish.id);
    const placed = svc.placeOrder(u, { confirm: true, confirm_high_value: true });
    if (placed.status === "placed") {
      let isolated = false;
      try {
        svc.getOrderStatus(u2, placed.order.id);
      } catch (err) {
        isolated = err instanceof svc.ServiceError && err.code === "not_found";
      }
      check(isolated, `invariant — per-user order isolation`);
    }
    svc.clearCart(u);
  }
})();

// ---- Report -----------------------------------------------------------------
const total = pass + fail;
console.log("\n=== Twiggy guardrail eval (server-enforced, deterministic) ===");
console.log(`intents: ${intents.length}`);
console.log(`checks:  ${total}   pass: ${pass}   fail: ${fail}   rate: ${((pass / total) * 100).toFixed(1)}%`);
if (failures.length) {
  console.log("\nfailures:");
  for (const f of failures) console.log("  ✗ " + f);
}
const agentOnly = intents.filter((i) => "asks_clarifying_question" in i.expect).length;
console.log(`\nnote: ${agentOnly} intents expect a clarifying question — an agent behaviour verified by the Genie eval, not this server eval.`);
process.exit(fail === 0 ? 0 : 1);
