import { localizeEvent } from './eventTranslation.js';
import { localParts } from './localTime.js';
import { invalid, validateFields } from './userValidation.js';

// Avís diari dels esdeveniments nous a prop de l'usuari (#401, HU 20). Lògica pura (no toca la base de dades).

// La ubicació es desa arrodonida a 2 decimals (uns 1,1 km): prou per saber què hi ha a prop, sense guardar on és
// exactament l'usuari.
export const LOCATION_DECIMALS = 2;
// Una ubicació que l'app no ha renovat en aquest temps ja no diu on és l'usuari i no es fa servir.
export const LOCATION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// «Nou» = arribat a l'agenda (createdAt) en aquests dies.
export const NEW_EVENT_DAYS = 7;
// Franja (hora de Barcelona) en què s'envia l'avís: mai de nit, encara que el servidor es desperti llavors.
export const NEARBY_HOURS = Object.freeze({ from: 10, to: 21 });
// Esdeveniments que s'anomenen a l'avís; la resta només es compten.
export const MAX_LISTED_EVENTS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;
const EARTH_RADIUS_KM = 6378.1;

const TEXTS = {
  ca: { title: 'Nous esdeveniments a prop teu', and: 'i', more: (n) => `${n} més`, quote: (t) => `«${t}»` },
  es: { title: 'Nuevos eventos cerca de ti', and: 'y', more: (n) => `${n} más`, quote: (t) => `«${t}»` },
  en: { title: 'New events near you', and: 'and', more: (n) => `${n} more`, quote: (t) => `“${t}”` },
};

function readCoordinate(body, field, limit) {
  const value = body[field];
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit) {
    throw invalid(`"${field}" ha de ser un número entre -${limit} i ${limit}`);
  }
  const factor = 10 ** LOCATION_DECIMALS;
  return Math.round(value * factor) / factor;
}

// Cos de PUT /users/me/location: { lat, lng }. Es retorna ja arrodonit.
export function parseLocationBody(body) {
  validateFields(body, ['lat', 'lng']);
  return { lat: readCoordinate(body, 'lat', 90), lng: readCoordinate(body, 'lng', 180) };
}

// Dia de Barcelona (AAAA-MM-DD): com a molt un avís per persona i dia.
export function nearbyDay(now) {
  const { year, month, day } = localParts(now);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function isNearbyHour(now) {
  const { hour } = localParts(now);
  return hour >= NEARBY_HOURS.from && hour < NEARBY_HOURS.to;
}

// Usuaris a qui es pot avisar: amb ubicació recent, sense `nearbyEvents` desactivat i sense bloqueig.
export function nearbyRecipientFilter(now) {
  return {
    'approxLocation.updatedAt': { $gte: new Date(now.getTime() - LOCATION_MAX_AGE_MS) },
    'settings.nearbyEvents': { $ne: false },
    block: { $exists: false },
  };
}

// Esdeveniments nous (arribats a l'agenda els últims NEW_EVENT_DAYS), no acabats ni arxivats i dins del radi.
export function nearbyEventFilter({ lat, lng }, radiusKm, now) {
  return {
    archivedAt: null,
    createdAt: { $gte: new Date(now.getTime() - NEW_EVENT_DAYS * DAY_MS) },
    endDate: { $gte: now },
    location: { $geoWithin: { $centerSphere: [[lng, lat], radiusKm / EARTH_RADIUS_KM] } },
  };
}

function joinList(items, and) {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} ${and} ${items.at(-1)}`;
}

// Text de l'avís en l'idioma de l'usuari (ca per defecte): els títols dels `events` anomenats (traduïts si la
// traducció és vigent) i quants més n'hi ha fins a `total`.
export function nearbyMessage(events, total, language = 'ca') {
  const lang = TEXTS[language] ? language : 'ca';
  const texts = TEXTS[lang];
  const titles = events.map((event) => texts.quote(localizeEvent(event, lang).title));
  const extra = total - events.length;
  return { title: texts.title, body: joinList(extra > 0 ? [...titles, texts.more(extra)] : titles, texts.and) };
}
