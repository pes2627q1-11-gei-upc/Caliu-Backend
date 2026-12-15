// Converts the GET /events parameters (query string) into a MongoDB filter.
// It is pure logic (does not touch the database), so it can be tested easily.

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
export const DEFAULT_NEARBY_RADIUS_KM = 10;
// Map (#116, HU #6): in a dense area, the app requests all the events of the visible region
// at once (now with limit=250) and groups them into clusters. With the general maximum of 100 some were left
// out. Only /events/nearby accepts this maximum: it is a query bounded by the radius.
export const MAX_NEARBY_LIMIT = 500;

export class QueryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'QueryError';
    this.status = 400;
  }
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Accepts "a,b" and also ?x=a&x=b
function toList(value) {
  if (value === undefined) return [];
  const arr = Array.isArray(value) ? value : String(value).split(',');
  return arr.map((s) => String(s).trim()).filter(Boolean);
}

function parseNumber(value, name, min, max) {
  const text = String(value).trim();
  const n = Number(text);
  if (text === '' || !Number.isFinite(n) || n < min || n > max) {
    throw new QueryError(`Paràmetre "${name}" invàlid (ha de ser un número entre ${min} i ${max})`);
  }
  return n;
}

function parseDate(value, name) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new QueryError(`Paràmetre "${name}" invàlid (format ISO 8601, p. ex. 2026-10-25T00:00:00+02:00)`);
  }
  return d;
}

function parsePositiveInt(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new QueryError(`Paràmetre "${name}" invàlid (enter >= 1)`);
  }
  return n;
}

function parsePriceFilter(value) {
  if (typeof value !== 'string') {
    throw new QueryError('Paràmetre "price" invàlid (ha de ser "free" o "paid")');
  }
  const s = value.trim().toLowerCase();
  if (s === 'free' || s === 'paid') return s;
  throw new QueryError('Paràmetre "price" invàlid (ha de ser "free" o "paid")');
}

export function parseEventQuery(query = {}, now = new Date(), { maxLimit = MAX_LIMIT, language = null } = {}) {
  const filter = {};

  // --- Dates: an event matches if its interval overlaps [from, to].
  // By default (without "from") only events that have not ended yet are shown.
  const from = query.from !== undefined ? parseDate(query.from, 'from') : now;
  const to = query.to !== undefined ? parseDate(query.to, 'to') : null;
  if (to && to < from) throw new QueryError('"to" ha de ser posterior a "from"');
  filter.endDate = { $gte: from };
  if (to) filter.startDate = { $lte: to };
  // Archived ones (#285) do not appear in the catalog, not even with a past "from"; they can be queried by id.
  filter.archivedAt = null;

  // --- Categories and tags (exact match)
  const categories = toList(query.category);
  if (categories.length) filter.categories = { $in: categories };
  const tags = toList(query.tag);
  if (tags.length) filter.tags = { $in: tags };

  // --- Price: "free" (price = 0) or "paid" (price > 0)
  if (query.price !== undefined) {
    const price = parsePriceFilter(query.price);
    filter.price = price === 'free' ? 0 : { $gt: 0 };
  }

  // --- Comarca / municipality: full name, case- and accent-insensitive.
  // They accept several values ("a,b" or ?x=a&x=b): the event must match one of them.
  // "municipi" is the official parameter name; "municipality" is kept as an alias.
  const comarques = toList(query.comarca);
  if (comarques.length) {
    filter.comarca = { $in: comarques.map((v) => accentInsensitiveRegex(v, { exact: true })) };
  }
  const municipis = [...toList(query.municipi), ...toList(query.municipality)];
  if (municipis.length) {
    filter.municipality = { $in: municipis.map((v) => accentInsensitiveRegex(v, { exact: true })) };
  }

  // --- Free-text search: title, venue, municipality or tags
  const q = query.q !== undefined ? String(query.q).trim() : '';
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ title: rx }, { venue: rx }, { municipality: rx }, { tags: rx }];
    if (language === 'es' || language === 'en') {
      filter.$or.push({ [`translations.${language}.title.text`]: rx });
    }
  }

  // --- Proximity
  const hasLat = query.lat !== undefined;
  const hasLng = query.lng !== undefined;
  const hasRadius = query.radiusKm !== undefined;
  if (hasLat !== hasLng) throw new QueryError('Cal enviar "lat" i "lng" junts');
  if (hasRadius && !hasLat) throw new QueryError('"radiusKm" requereix "lat" i "lng"');

  let geo = null;
  if (hasLat) {
    geo = {
      lat: parseNumber(query.lat, 'lat', -90, 90),
      lng: parseNumber(query.lng, 'lng', -180, 180),
      maxDistance: null, // in meters; null = no limit (only sorts by distance)
    };
    if (hasRadius) geo.maxDistance = parseNumber(query.radiusKm, 'radiusKm', 0.1, 500) * 1000;
  }

  // --- Pagination
  const page = query.page !== undefined ? parsePositiveInt(query.page, 'page') : 1;
  const limit = Math.min(
    query.limit !== undefined ? parsePositiveInt(query.limit, 'limit') : DEFAULT_LIMIT,
    maxLimit,
  );

  return { filter, geo, page, limit, skip: (page - 1) * limit };
}

// --- Text search (GET /events/search) -------------------------------------------------
const MAX_SEARCH_LENGTH = 100;
const MAX_SEARCH_TERMS = 8;

// Letters considered equivalent with/without accent: "musica" finds "Música", "classica" finds "clàssica".
const ACCENT_CLASSES = {
  a: 'aàáâäAÀÁÂÄ',
  e: 'eèéêëEÈÉÊË',
  i: 'iìíîïIÌÍÎÏ',
  o: 'oòóôöOÒÓÔÖ',
  u: 'uùúûüUÙÚÛÜ',
  c: 'cçCÇ',
  n: 'nñNÑ',
};

const stripAccents = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Regex that ignores case and accents. The user's text is escaped: it is never interpreted as a regex.
// By default it searches the text as a fragment; with { exact: true } it must match the whole field.
export function accentInsensitiveRegex(text, { exact = false } = {}) {
  const escaped = escapeRegex(stripAccents(text));
  const pattern = escaped.replace(/[aeioucn]/gi, (ch) => `[${ACCENT_CLASSES[ch.toLowerCase()]}]`);
  return new RegExp(exact ? `^${pattern}$` : pattern, 'i');
}

// Same filters, pagination and order as GET /events, but with "q" required and evaluated ONLY
// against the title and tags. Each word of "q" must match the title OR some
// tag (so "teatre infantil" finds an event with both those tags).
export function parseSearchQuery(query = {}, now = new Date(), { language = null } = {}) {
  const raw = Array.isArray(query.q) ? query.q.join(' ') : query.q;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new QueryError('Paràmetre "q" obligatori (text a cercar)');
  }
  const q = raw.trim();
  if (q.length > MAX_SEARCH_LENGTH) {
    throw new QueryError(`Paràmetre "q" massa llarg (màxim ${MAX_SEARCH_LENGTH} caràcters)`);
  }

  // "q" is not passed to parseEventQuery: there it also searches venue and municipality, and we do not want that here.
  const { q: _q, ...rest } = query;
  const parsed = parseEventQuery(rest, now);

  const terms = q.split(/\s+/).slice(0, MAX_SEARCH_TERMS);
  parsed.filter.$and = terms.map((term) => {
    const rx = accentInsensitiveRegex(term);
    const $or = [{ title: rx }, { tags: rx }];
    if (language === 'es' || language === 'en') {
      $or.push({ [`translations.${language}.title.text`]: rx });
    }
    return { $or };
  });

  return { ...parsed, q };
}

// --- Nearby events (GET /events/nearby) --------------------------------------------
// Same filters, pagination and response as GET /events, but "lat" and "lng" are required and,
// if "radiusKm" is not sent, a default radius is used (so there is always a distance limit).
// The result is always sorted by distance and each item includes "distanceMeters".
// "limit" accepts up to MAX_NEARBY_LIMIT (by default, 20 like GET /events).
export function parseNearbyQuery(query = {}, now = new Date()) {
  if (query.lat === undefined || query.lng === undefined) {
    throw new QueryError('Paràmetres "lat" i "lng" obligatoris');
  }
  const withRadius = { ...query, radiusKm: query.radiusKm ?? DEFAULT_NEARBY_RADIUS_KM };
  return parseEventQuery(withRadius, now, { maxLimit: MAX_NEARBY_LIMIT });
}
