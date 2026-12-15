import { localizeEvent } from './eventTranslation.js';
import { localParts } from './localTime.js';
import { invalid, validateFields } from './userValidation.js';

// Daily notification of new events near the user (#401, HU 20). Pure logic (does not touch the database).

// The location is stored rounded to 2 decimals (about 1.1 km): enough to know what is nearby, without storing exactly
// where the user is.
export const LOCATION_DECIMALS = 2;
// A location the app has not renewed within this time no longer says where the user is and is not used.
export const LOCATION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// «New» = added to the agenda (createdAt) within these days.
export const NEW_EVENT_DAYS = 7;
// Time window (Barcelona time) in which the notification is sent: never at night, even if the server wakes up then.
export const NEARBY_HOURS = Object.freeze({ from: 10, to: 21 });
// Events named in the notification; the rest are only counted.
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

// PUT /users/me/location body: { lat, lng }. It is returned already rounded.
export function parseLocationBody(body) {
  validateFields(body, ['lat', 'lng']);
  return { lat: readCoordinate(body, 'lat', 90), lng: readCoordinate(body, 'lng', 180) };
}

// Barcelona day (YYYY-MM-DD): at most one notification per person and day.
export function nearbyDay(now) {
  const { year, month, day } = localParts(now);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function isNearbyHour(now) {
  const { hour } = localParts(now);
  return hour >= NEARBY_HOURS.from && hour < NEARBY_HOURS.to;
}

// Users who can be notified: with a recent location, without `nearbyEvents` disabled and not blocked.
export function nearbyRecipientFilter(now) {
  return {
    'approxLocation.updatedAt': { $gte: new Date(now.getTime() - LOCATION_MAX_AGE_MS) },
    'settings.nearbyEvents': { $ne: false },
    block: { $exists: false },
  };
}

// New events (added to the agenda in the last NEW_EVENT_DAYS), not ended or archived and within the radius.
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

// Notification text in the user's language (ca by default): the titles of the named `events` (translated if the
// translation is current) and how many more there are up to `total`.
export function nearbyMessage(events, total, language = 'ca') {
  const lang = TEXTS[language] ? language : 'ca';
  const texts = TEXTS[lang];
  const titles = events.map((event) => texts.quote(localizeEvent(event, lang).title));
  const extra = total - events.length;
  return { title: texts.title, body: joinList(extra > 0 ? [...titles, texts.more(extra)] : titles, texts.and) };
}
