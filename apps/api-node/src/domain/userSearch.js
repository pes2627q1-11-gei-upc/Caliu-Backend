import { invalid } from './userValidation.js';

// Paràmetres de GET /users/search (#355). Lògica pura, sense base de dades.
const ALLOWED_PARAMS = ['q', 'page', 'limit'];
export const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 30; // la mida màxima d'un username
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
// Mateixos caràcters que admet normalizeUsername: una cerca amb qualsevol altre no pot trobar res.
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
  // Un paràmetre repetit (?q=a&q=b) arriba com a llista: es rebutja igual que un q buit o massa curt.
  const q = typeof query.q === 'string' ? query.q.trim().normalize('NFC') : '';
  if (!QUERY_SHAPE.test(q)) {
    throw invalid(`"q" ha de tenir entre ${MIN_QUERY_LENGTH} i ${MAX_QUERY_LENGTH} lletres, números, punts, guions o guions baixos`);
  }
  const page = query.page !== undefined ? parsePositiveInt(query.page, 'page') : 1;
  const limit = Math.min(query.limit !== undefined ? parsePositiveInt(query.limit, 'limit') : DEFAULT_LIMIT, MAX_LIMIT);
  // Coincidència parcial (en qualsevol posició del username) sense distingir majúscules.
  return { pattern: new RegExp(escapeRegex(q), 'i'), page, limit, skip: (page - 1) * limit };
}
