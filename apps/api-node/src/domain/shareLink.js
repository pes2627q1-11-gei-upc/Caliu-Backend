import { randomBytes } from 'node:crypto';

// Enllaços compartits d'una llista d'esdeveniments (#341, HU 238). Lògica pura (no toca la base de dades).

export const MAX_SHARE_EVENTS = 50;
export const SHARE_CODE_LENGTH = 10;
export const INVALID_EVENT_IDS_MESSAGE = `Cal una llista "eventIds" d'entre 1 i ${MAX_SHARE_EVENTS} identificadors d'esdeveniment vàlids i sense repetir`;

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

// URL pública de l'enllaç: PUBLIC_SHARE_BASE_URL (on es publicarà la pàgina /s/{code}, #344) i, si no n'hi ha,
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
