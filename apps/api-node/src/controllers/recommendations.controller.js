import Interaction from '../models/Interaction.js';
import { loadRecommenderWeights } from '../models/RecommenderConfig.js';
import { DEFAULT_WEIGHTS } from '../domain/recommenderWeights.js';
import { parseEventQuery, QueryError } from '../domain/eventQuery.js';
import { eventLanguage } from '../domain/eventLanguage.js';
import { activityRadiusKm, rankEvents } from '../domain/recommendationScore.js';
import { findEvents, toApi } from './events.controller.js';

const ALLOWED_PARAMS = ['lat', 'lng', 'page', 'limit', 'lang'];
// Candidates that are scored at most: the nearest ones (with location) or the upcoming ones by date.
export const MAX_CANDIDATES = 200;

// GET /recommendations parameters (#120): optional location (lat and lng) and pagination. The radius is not a
// parameter: it is the user's activity radius (proximitatKm, #123). Validation is that of GET /events.
function parseRecommendationQuery(query, proximitatKm) {
  const unknown = Object.keys(query).filter((key) => !ALLOWED_PARAMS.includes(key));
  if (unknown.length) throw new QueryError(`Paràmetre no admès: ${unknown.join(', ')}`);
  const withRadius = query.lat !== undefined ? { ...query, radiusKm: activityRadiusKm(proximitatKm) } : query;
  return parseEventQuery(withRadius);
}

// The user's favorite events (only the data the algorithm uses).
async function favoriteEvents(userId) {
  const interactions = await Interaction.find({ userId, type: 'favorite' })
    .populate('eventId', 'categories tags')
    .lean();
  return interactions.map(({ eventId }) => eventId).filter(Boolean);
}

// If the weights cannot be read, recommendations use the defaults. The error is not shown because it may
// contain the database URI.
async function weightsOrDefaults() {
  try {
    return await loadRecommenderWeights();
  } catch {
    console.error('No s’han pogut llegir els pesos del recomanador; es fan servir els per defecte');
    return { ...DEFAULT_WEIGHTS };
  }
}

// GET /recommendations (#120, HU #8): recommended events for the authenticated user, sorted by
// score (#119). A user without history gets nearby ones (with location) or upcoming ones by date.
// Readjustment when marking a favorite (#158, HU #46): the taste profile is computed on every request from the
// current favorites, so adding or removing one is reflected in the next request, without storing or
// invalidating anything. The route responds with Cache-Control: no-store so no client reuses a stale one.
export async function getRecommendations(req, res, next) {
  try {
    const language = eventLanguage(req, res);
    const parsed = parseRecommendationQuery(req.query, req.user.proximitatKm);
    const [favorites, weights, candidates] = await Promise.all([
      favoriteEvents(req.user._id),
      weightsOrDefaults(),
      findEvents({ ...parsed, limit: MAX_CANDIDATES, skip: 0 }),
    ]);
    const ranked = rankEvents(candidates.items, {
      favorites,
      preferences: req.user.preferences,
      weights,
      proximitatKm: req.user.proximitatKm,
    });
    const items = ranked.slice(parsed.skip, parsed.skip + parsed.limit)
      .map(({ event, score }) => ({ ...toApi(event, null, language), score: Math.round(score * 100) / 100 }));
    res.json({ items, page: parsed.page, limit: parsed.limit, total: ranked.length });
  } catch (err) {
    next(err);
  }
}
