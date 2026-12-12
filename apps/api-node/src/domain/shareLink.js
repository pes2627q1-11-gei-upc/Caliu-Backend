import { randomBytes } from 'node:crypto';
import { localizeEvent } from './eventTranslation.js';

// Enllaços compartits d'una llista d'esdeveniments (#341, HU 238). Lògica pura (no toca la base de dades).

export const MAX_SHARE_EVENTS = 50;
export const SHARE_CODE_LENGTH = 10;
export const INVALID_EVENT_IDS_MESSAGE = `Cal una llista "eventIds" d'entre 1 i ${MAX_SHARE_EVENTS} identificadors d'esdeveniment vàlids i sense repetir`;

export const SHARE_CODE_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${SHARE_CODE_LENGTH}}$`);

const OBJECT_ID = /^[a-f0-9]{24}$/i;

// Valida `eventIds` del cos de POST /share-links: una llista d'1 a MAX_SHARE_EVENTS ObjectId en hexadecimal,
// sense repetits (sense distingir majúscules). Retorna els identificadors en minúscules i en el mateix ordre,
// o null si la llista no és vàlida.
export function parseShareEventIds(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_SHARE_EVENTS) return null;
  if (!value.every((id) => typeof id === 'string' && OBJECT_ID.test(id))) return null;
  const ids = value.map((id) => id.toLowerCase());
  return new Set(ids).size === ids.length ? ids : null;
}

// Codi públic de l'enllaç: SHARE_CODE_LENGTH caràcters base64url (A-Z, a-z, 0-9, - i _), uns 60 bits d'atzar.
// No es pot endevinar ni recórrer, i no conté cap dada de qui l'ha creat (RNF-12).
export function generateShareCode(random = randomBytes) {
  return random(8).toString('base64url').slice(0, SHARE_CODE_LENGTH);
}

// URL pública de l'enllaç: PUBLIC_SHARE_BASE_URL si la pàgina /s/{code} (#344) es publica en un altre domini; si no,
// la de l'API, com els avatars. Accepta la base amb o sense barra final.
export function shareLinkUrl(code, env = process.env) {
  const base = env.PUBLIC_SHARE_BASE_URL || env.PUBLIC_API_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:3000';
  // Sense expressió regular: /\/+$/ és lenta amb moltes barres seguides (avís S8786 de Sonar).
  let end = base.length;
  while (base[end - 1] === '/') end -= 1;
  return `${base.slice(0, end)}/s/${code}`;
}

// Resposta de la creació. Mai inclou `createdBy`.
export function shareLinkToApi(link, env = process.env) {
  return {
    code: link.code,
    url: shareLinkUrl(link.code, env),
    eventIds: link.eventIds.map(String),
    createdAt: link.createdAt,
  };
}

// Codi rebut a GET /share-links/{code}: si no té el format, l'enllaç no pot existir i no cal consultar MongoDB.
export const isShareCode = (value) => typeof value === 'string' && SHARE_CODE_PATTERN.test(value);

// Camps de l'esdeveniment que llegeix la consulta pública (inclosos els de les traduccions del títol).
export const PUBLIC_EVENT_FIELDS = 'title startDate endDate municipality address url images sourceLanguage translations';

// Estat d'un esdeveniment de l'enllaç (#342): `missing` si s'ha esborrat, `past` si ja ha acabat i `upcoming` si
// encara no. Sense data de fi, compta la d'inici, com a la resta de l'API. No es mira `archivedAt` (#285): l'arxivat
// surt de la mateixa data, però si l'agenda allarga un esdeveniment no es desfà fins a la següent execució diària.
export function shareEventStatus(event, now = new Date()) {
  if (!event) return 'missing';
  return (event.endDate ?? event.startDate) < now ? 'past' : 'upcoming';
}

// URL normalitzada si és d'un dels protocols admesos; si no (p. ex. `javascript:`), null.
export function safeUrl(value, protocols = ['https:', 'http:']) {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  return protocols.includes(url.protocol) ? url.href : null;
}

// Esdeveniment tal com surt a la consulta pública (#342): llista explícita de camps, sense dades de contacte
// (correu, telèfon) ni cap camp intern. Un esdeveniment esborrat només porta l'id i l'estat. El títol, en
// l'idioma demanat si n'hi ha traducció vigent (vegeu domain/eventTranslation.js). Les URL només hi surten si són
// segures: l'enllaç oficial, http(s), i la imatge, https. Els clients (la pàgina i l'app, #346) les poden obrir tal qual.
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
  const officialUrl = safeUrl(event.url);
  if (officialUrl) out.officialUrl = officialUrl;
  const imageUrl = safeUrl(event.images?.[0], ['https:']);
  if (imageUrl) out.imageUrl = imageUrl;
  out.status = shareEventStatus(event, now);
  return out;
}
