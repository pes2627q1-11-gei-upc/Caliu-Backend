import { invalid } from './userValidation.js';

// GET /users/search parameters (#355). Pure logic, no database.
const ALLOWED_PARAMS = ['q', 'page', 'limit'];
export const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 30; // the maximum length of a username
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
// Same characters accepted by normalizeUsername: a search with any other one cannot find anything.
const QUERY_SHAPE = new RegExp(`^[\\p{L}\\p{N}_.-]{${MIN_QUERY_LENGTH},${MAX_QUERY_LENGTH}}$`, 'u');

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parsePositiveInt(value, name) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(n) || n < 1) throw invalid(`Paràmetre "${name}" invàlid (enter >= 1)`);
  return n;
}

export function parseUserSearch(query) {
  if (Object.keys(query).some((key) => !ALLOWED_PARAMS.includes(key))) {
    throw invalid('Paràmetres de cerca no vàlids');
  }
  // A repeated parameter (?q=a&q=b) arrives as a list: it is rejected like an empty or too short q.
  const q = typeof query.q === 'string' ? query.q.trim().normalize('NFC') : '';
  if (!QUERY_SHAPE.test(q)) {
    throw invalid(`"q" ha de tenir entre ${MIN_QUERY_LENGTH} i ${MAX_QUERY_LENGTH} lletres, números, punts, guions o guions baixos`);
  }
  const page = query.page !== undefined ? parsePositiveInt(query.page, 'page') : 1;
  const limit = Math.min(query.limit !== undefined ? parsePositiveInt(query.limit, 'limit') : DEFAULT_LIMIT, MAX_LIMIT);
  // Partial match (at any position of the username), case-insensitive.
  return { pattern: new RegExp(escapeRegex(q), 'i'), page, limit, skip: (page - 1) * limit };
}
