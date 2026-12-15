import mongoose from 'mongoose';
import { DEFAULT_WEIGHTS, WEIGHT_KEYS, hasPositiveWeight, validateWeights } from '../domain/recommenderWeights.js';

// Recommender configuration (#126): a single document with the weights, so they can be
// adjusted without modifying the code or redeploying (HU #10).
export const RECOMMENDER_CONFIG_ID = 'default';

const weight = { type: Number, min: 0 };

const recommenderConfigSchema = new mongoose.Schema(
  {
    _id: { type: String, default: RECOMMENDER_CONFIG_ID },
    weights: {
      favoriteCategories: weight,
      favoriteTags: weight,
      preferences: weight,
      proximity: weight,
    },
  },
  { timestamps: true },
);

const RecommenderConfig = mongoose.model('RecommenderConfig', recommenderConfigSchema);

// Current weights: the valid ones stored in the DB, and the defaults for the rest.
// Without a document (or with wrongly hand-edited values) the recommender works the same.
export async function loadRecommenderWeights() {
  const config = await RecommenderConfig.findById(RECOMMENDER_CONFIG_ID).lean();
  const stored = Object.entries(config?.weights ?? {}).filter(([key, value]) =>
    WEIGHT_KEYS.includes(key) && typeof value === 'number' && Number.isFinite(value) && value >= 0);
  const weights = { ...DEFAULT_WEIGHTS, ...Object.fromEntries(stored) };
  // Same rule as validateWeights: with all weights at 0 the defaults are used.
  return hasPositiveWeight(weights) ? weights : { ...DEFAULT_WEIGHTS };
}

// Admin script (#127): applies a change (full or partial) over the current weights,
// validates it and saves it. If it is not valid, it throws an error and nothing is saved.
export async function saveRecommenderWeights(changes) {
  const weights = validateWeights(changes, await loadRecommenderWeights());
  await RecommenderConfig.findByIdAndUpdate(
    RECOMMENDER_CONFIG_ID,
    { $set: { weights } },
    { upsert: true, new: true, runValidators: true },
  );
  return weights;
}

// Goes back to the default weights by deleting the stored configuration.
export async function resetRecommenderWeights() {
  await RecommenderConfig.deleteOne({ _id: RECOMMENDER_CONFIG_ID });
  return { ...DEFAULT_WEIGHTS };
}

export default RecommenderConfig;
