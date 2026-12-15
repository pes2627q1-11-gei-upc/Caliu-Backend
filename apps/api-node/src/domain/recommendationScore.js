import { DEFAULT_NEARBY_RADIUS_KM } from './eventQuery.js';
import { DEFAULT_WEIGHTS } from './recommenderWeights.js';

// Recommendation algorithm (#119, HU #8): scores the candidate events according to the user's favorites,
// preferences and proximity, with configurable weights (#126):
//
//   score = favoriteCategories × share of favorites sharing some category
//         + favoriteTags       × share of favorites sharing some tag
//         + preferences        × (1 if some category is among the preferences, 0 otherwise)
//         + proximity          × (1 − distance / radius; 0 outside the radius or without distance)
//
// Each term goes from 0 to 1. It is pure logic (does not touch the database): it receives the already loaded data.

// Without accents, spaces or capitals: "Música" and "musica" count the same (like the search).
const normalize = (value) => String(value).normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
const toSet = (values) => new Set((values ?? []).map(normalize).filter(Boolean));

// User's activity radius (#123). If proximitatKm is null or missing, the same default radius
// as GET /events/nearby.
export function activityRadiusKm(proximitatKm) {
  return typeof proximitatKm === 'number' && proximitatKm > 0 ? proximitatKm : DEFAULT_NEARBY_RADIUS_KM;
}

// Taste profile: categories and tags of each favorite event, and the preferences.
export function buildProfile(favorites = [], preferences = []) {
  return {
    favorites: favorites.map((event) => ({ categories: toSet(event.categories), tags: toSet(event.tags) })),
    preferences: toSet(preferences),
  };
}

// Share of favorites (from 0 to 1) that share some category or tag (`key`) with the event.
function favoriteShare(profile, values, key) {
  const own = toSet(values);
  if (!profile.favorites.length || !own.size) return 0;
  const matches = profile.favorites.filter((favorite) => [...favorite[key]].some((value) => own.has(value)));
  return matches.length / profile.favorites.length;
}

// 1 at the same location, 0 at the edge of the radius or beyond. distanceMeters is computed by $geoNear.
function proximityScore(distanceMeters, radiusKm) {
  if (typeof distanceMeters !== 'number' || !Number.isFinite(distanceMeters)) return 0;
  return Math.max(0, 1 - distanceMeters / (radiusKm * 1000));
}

export function scoreEvent(event, profile, weights = DEFAULT_WEIGHTS, radiusKm = DEFAULT_NEARBY_RADIUS_KM) {
  const terms = {
    favoriteCategories: favoriteShare(profile, event.categories, 'categories'),
    favoriteTags: favoriteShare(profile, event.tags, 'tags'),
    preferences: [...toSet(event.categories)].some((category) => profile.preferences.has(category)) ? 1 : 0,
    proximity: proximityScore(event.distanceMeters, radiusKm),
  };
  return Object.entries(terms).reduce((sum, [key, value]) => sum + weights[key] * value, 0);
}

const startTime = (event) => new Date(event.startDate).getTime() || 0;

// Recommendations: excludes events that are already favorites, scores the rest and sorts them by
// score. On ties, first the one that starts earlier and then by identifier (stable order).
export function rankEvents(events, { favorites = [], preferences = [], weights = DEFAULT_WEIGHTS, proximitatKm } = {}) {
  const profile = buildProfile(favorites, preferences);
  const radiusKm = activityRadiusKm(proximitatKm);
  const favoriteIds = new Set(favorites.map((event) => String(event._id)));
  return events
    .filter((event) => !favoriteIds.has(String(event._id)))
    .map((event) => ({ event, score: scoreEvent(event, profile, weights, radiusKm) }))
    .sort((a, b) => b.score - a.score
      || startTime(a.event) - startTime(b.event)
      || String(a.event._id).localeCompare(String(b.event._id)));
}
