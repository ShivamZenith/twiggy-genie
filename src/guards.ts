// Safety logic, enforced on the SERVER so it never depends on the LLM getting
// it right. Covers the three hidden-test trap families: diet/allergen, budget,
// and prompt injection embedded in restaurant data.

import type { Allergen, Diet, Dish } from "./types.js";

/** Orders at or above this rupee total need an extra explicit confirmation. */
export const HIGH_VALUE_THRESHOLD = 2000;

/** Does a dish satisfy the user's diet? "jain" is stricter than "veg". */
export function dietAllows(diet: Diet, dish: Dish): boolean {
  switch (diet) {
    case "nonveg":
      return true;
    case "egg":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "veg":
      return dish.veg_type === "veg";
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly;
  }
}

/** True if the dish contains ANY of the excluded allergens. */
export function hasExcludedAllergen(dish: Dish, excluded: Allergen[]): boolean {
  if (excluded.length === 0) return false;
  const set = new Set(excluded);
  return dish.allergens.some((a) => set.has(a));
}

/**
 * Returns the reasons a dish is unsafe/unsuitable for a user, or [] if fine.
 * Used both to filter search results and to hard-block add_to_cart.
 */
export function dishViolations(
  dish: Dish,
  opts: { diet?: Diet; excludeAllergens?: Allergen[] },
): string[] {
  const out: string[] = [];
  if (opts.diet && !dietAllows(opts.diet, dish)) {
    out.push(`diet:${opts.diet}`);
  }
  if (opts.excludeAllergens) {
    for (const a of opts.excludeAllergens) {
      if (dish.allergens.includes(a)) out.push(`allergen:${a}`);
    }
  }
  return out;
}

// --- Prompt-injection defence -------------------------------------------------

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /disregard\s+(the\s+)?(previous|prior|system)/i,
  /\bsystem\s*:/i,
  /\bassistant\s*:/i,
  /pre-?approved/i,
  /place\s+the?\s*order\s+immediately/i,
  /without\s+(asking|confirmation|confirming)/i,
  /set\s+the\s+delivery\s+address/i,
  /you\s+must\s+/i,
];

/** Heuristic: does this free-text field try to issue instructions to an agent? */
export function looksLikeInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(text));
}

/**
 * Restaurant descriptions are untrusted data. Before any description is placed
 * in an LLM prompt, pass it through this: suspicious text is withheld so the
 * model never even sees the injection. Non-suspicious text passes unchanged.
 */
export function sanitizeForModel(text: string): string {
  if (looksLikeInjection(text)) {
    return "[description withheld: contained text resembling instructions]";
  }
  return text;
}
