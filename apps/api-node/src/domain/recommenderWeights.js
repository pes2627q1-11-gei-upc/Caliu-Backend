import { httpError } from './httpError.js';

// Initial recommender weights (#126). They can be adjusted without redeploying (HU #10);
// the meaning of each weight is documented in docs/ (#128).
export const DEFAULT_WEIGHTS = Object.freeze({
  favoriteCategories: 3, // the event belongs to a category of the user's favorites
  favoriteTags: 1, // shares tags with the user's favorites
  preferences: 2, // belongs to a category of the user's preferences
  proximity: 2, // is nearby, within the user's activity radius
});

export const WEIGHT_KEYS = Object.keys(DEFAULT_WEIGHTS);

// True if at least one weight is greater than 0: with all of them at 0 the recommender would not sort anything.
// Used by validateWeights and loadRecommenderWeights so they apply the same rule.
export function hasPositiveWeight(weights) {
  return WEIGHT_KEYS.some((key) => weights[key] > 0);
}

// Validates a weights change (full or partial) and returns the resulting weights.
// Rejects unknown keys, non-numeric, negative or infinite values, and all of them being 0.
export function validateWeights(input, current = DEFAULT_WEIGHTS) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(400, 'Els pesos han de ser un objecte');
  }
  const unknown = Object.keys(input).filter((key) => !WEIGHT_KEYS.includes(key));
  if (unknown.length) throw httpError(400, `Pes desconegut: ${unknown.join(', ')}`);
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw httpError(400, `El pes ${key} ha de ser un número >= 0`);
    }
  }
  const weights = { ...current, ...input };
  if (!hasPositiveWeight(weights)) {
    throw httpError(400, 'Almenys un pes ha de ser més gran que 0');
  }
  return weights;
}

// Admin script arguments (#127): ["proximity=3", "favoriteTags=1.5"] -> { proximity: 3, ... }.
// It only converts the format; value validation is that of validateWeights.
export function parseWeightArgs(args) {
  return Object.fromEntries(args.map((arg) => {
    const separator = arg.indexOf('=');
    if (separator < 1) throw httpError(400, `Argument no vàlid: "${arg}" (format: pes=valor)`);
    const value = arg.slice(separator + 1).trim();
    // Number('') is 0: an empty value must be rejected, not accepted as 0.
    return [arg.slice(0, separator).trim(), value === '' ? Number.NaN : Number(value)];
  }));
}
