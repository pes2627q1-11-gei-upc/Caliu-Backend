import { randomBytes } from 'node:crypto';
import { localizeEvent } from './eventTranslation.js';

// Shared links of an event list (#341, HU 238). Pure logic (does not touch the database).

export const MAX_SHARE_EVENTS = 50;
export const SHARE_CODE_LENGTH = 10;
export const INVALID_EVENT_IDS_MESSAGE = `Cal una llista "eventIds" d'entre 1 i ${MAX_SHARE_EVENTS} identificadors d'esdeveniment vàlids i sense repetir`;

export const SHARE_CODE_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${SHARE_CODE_LENGTH}}$`);

const OBJECT_ID = /^[a-f0-9]{24}$/i;

// Validates `eventIds` from the POST /share-links body: a list of 1 to MAX_SHARE_EVENTS hexadecimal ObjectIds,
// without repeats (case-insensitive). Returns the identifiers in lowercase and in the same order,
// or null if the list is not valid.
export function parseShareEventIds(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_SHARE_EVENTS) return null;
  if (!value.every((id) => typeof id === 'string' && OBJECT_ID.test(id))) return null;
  const ids = value.map((id) => id.toLowerCase());
  return new Set(ids).size === ids.length ? ids : null;
}

// Public link code: SHARE_CODE_LENGTH base64url characters (A-Z, a-z, 0-9, - and _), about 60 random bits.
// It cannot be guessed or enumerated, and contains no data about who created it (RNF-12).
export function generateShareCode(random = randomBytes) {
  return random(8).toString('base64url').slice(0, SHARE_CODE_LENGTH);
}

// Public link URL: PUBLIC_SHARE_BASE_URL if the /s/{code} page (#344) is published on another domain; otherwise,
// the API's one, like the avatars. Accepts the base with or without a trailing slash.
export function shareLinkUrl(code, env = process.env) {
  const base = env.PUBLIC_SHARE_BASE_URL || env.PUBLIC_API_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:3000';
  // Without a regular expression: /\/+$/ is slow with many consecutive slashes (Sonar warning S8786).
  let end = base.length;
  while (base[end - 1] === '/') end -= 1;
  return `${base.slice(0, end)}/s/${code}`;
}

// Creation response. It never includes `createdBy`.
export function shareLinkToApi(link, env = process.env) {
  return {
    code: link.code,
    url: shareLinkUrl(link.code, env),
    eventIds: link.eventIds.map(String),
    createdAt: link.createdAt,
  };
}

// Code received at GET /share-links/{code}: if it does not have the format, the link cannot exist and MongoDB need not
// be queried.
export const isShareCode = (value) => typeof value === 'string' && SHARE_CODE_PATTERN.test(value);

// Event fields read by the public query (including those of the title translations).
export const PUBLIC_EVENT_FIELDS = 'title startDate endDate municipality address url images sourceLanguage translations';

// Status of a link event (#342): `missing` if it has been deleted, `past` if it has already ended and `upcoming` if
// not yet. Without an end date, the start date counts, as in the rest of the API. `archivedAt` (#285) is not checked:
// archiving follows from the same date, but if the agenda extends an event it is not undone until the next daily run.
export function shareEventStatus(event, now = new Date()) {
  if (!event) return 'missing';
  return (event.endDate ?? event.startDate) < now ? 'past' : 'upcoming';
}

// Event as it appears in the public query (#342): explicit list of fields, without contact data
// (email, phone) or any internal field. A deleted event only carries the id and the status. The title, in
// the requested language if there is a current translation (see domain/eventTranslation.js).
export function publicShareEvent(id, event, { now = new Date(), language = null } = {}) {
  if (!event) return { id, status: 'missing' };
  const { title } = localizeEvent(event, language);
  const out = {
    id,
    title,
    startDate: event.startDate,
    endDate: event.endDate ?? event.startDate,
    municipality: event.municipality ?? '',
  };
  if (event.address) out.address = event.address;
  if (event.url) out.officialUrl = event.url;
  if (event.images?.[0]) out.imageUrl = event.images[0];
  out.status = shareEventStatus(event, now);
  return out;
}
