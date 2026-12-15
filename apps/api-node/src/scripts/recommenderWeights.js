// Queries and modifies the recommender weights (#127, HU #10) without redeploying.
// Only those with database access (MONGO_URI) can run it: there is no API route.
//
//   npm run recommender:weights                                  -> shows the current weights
//   npm run recommender:weights -- proximity=3 favoriteTags=1.5  -> validates, saves and shows the new ones
//   npm run recommender:weights -- --reset                       -> goes back to the default weights
//
// The meaning of each weight is documented in docs/ (#128).
import mongoose from 'mongoose';
import { connectDB } from '../config/db.js';
import { parseWeightArgs } from '../domain/recommenderWeights.js';
import {
  loadRecommenderWeights,
  resetRecommenderWeights,
  saveRecommenderWeights,
} from '../models/RecommenderConfig.js';

async function run() {
  const args = process.argv.slice(2);
  const reset = args.includes('--reset');
  // The format is checked before connecting; the values are validated against the current weights.
  const changes = reset ? null : parseWeightArgs(args);
  await connectDB();

  let weights;
  if (reset) {
    weights = await resetRecommenderWeights();
    console.log('Pesos restablerts als valors per defecte:');
  } else if (args.length) {
    weights = await saveRecommenderWeights(changes);
    console.log('Pesos desats:');
  } else {
    weights = await loadRecommenderWeights();
    console.log('Pesos vigents:');
  }
  console.log(JSON.stringify(weights, null, 2));
  await mongoose.disconnect();
}

run().catch(async (err) => {
  // Validation errors explain what to fix; the rest (e.g. connection errors) may
  // contain the DB URI, so they are not shown.
  console.error(err.status === 400 ? `Pesos no vàlids: ${err.message}` : 'No s’han pogut gestionar els pesos del recomanador');
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
