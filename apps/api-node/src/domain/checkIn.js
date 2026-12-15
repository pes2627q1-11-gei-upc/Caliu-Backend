import { httpError } from './httpError.js';
import { invalid, validateFields } from './userValidation.js';
import { localParts, localToUtc } from './localTime.js';

// Check-in with geolocation (#244, HU #42): the user verifies that they attend an event.
// Pure logic (no database): body validation, distance and time window.

// Maximum distance to the event location. Wide enough for squares, parks and large venues.
export const CHECK_IN_RADIUS_METERS = 200;
// GPS accuracy (uncertainty radius given by the device) beyond which we do not trust it.
export const MAX_ACCURACY_METERS = 100;
// Margin before the start and after the end (arriving early, queues, overruns).
export const TIME_MARGIN_MS = 30 * 60 * 1000;

const EARTH_RADIUS_METERS = 6_371_008.8;

// Stable codes so the app can react without depending on the text (#143).
const rejected = (message, code) => httpError(422, message, code);

function readNumber(body, field, min, max) {
  const value = body[field];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw invalid(`"${field}" ha de ser un número entre ${min} i ${max}`);
  }
  return value;
}

// Request body: { lat, lng, accuracy? }. "accuracy" is the uncertainty radius in meters given by the GPS.
export function parseCheckInBody(body) {
  validateFields(body, ['lat', 'lng', 'accuracy']);
  const position = { lat: readNumber(body, 'lat', -90, 90), lng: readNumber(body, 'lng', -180, 180) };
  if (body.accuracy !== undefined) position.accuracy = readNumber(body, 'accuracy', 0, 100_000);
  return position;
}

const toRadians = (degrees) => (degrees * Math.PI) / 180;

// Great-circle distance (Haversine formula) between two points { lat, lng }, in meters.
export function distanceMeters(a, b) {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Actual end of the event (#397). Agenda data usually has the end at 23:59:59 of the last day and it is used
// as is. But there is not always a valid one, and then the event would end as soon as it starts:
//   - End at 00:00 Barcelona time: it is a date without time and the event lasts that whole day, as in the app
//     (eventHasEnded in lib/data/event_when.dart), which shows the check-in button until then.
//   - No end, or not after the start: its duration is unknown, and it is allowed until the end of the day it starts.
function effectiveEnd(start, end) {
  const hasDuration = end > start;
  const day = localParts(hasDuration ? end : start);
  const dateOnly = day.hour === 0 && day.minute === 0 && day.second === 0;
  if (hasDuration && !dateOnly) return end;
  return localToUtc(day.year, day.month, day.day + 1);
}

// Window in which check-in is allowed: from TIME_MARGIN_MS before the start to TIME_MARGIN_MS after the end. Agenda
// data has the start at 00:00 and the end at 23:59:59 of the last day, so the window covers all
// the days of the event.
export function checkInWindow(event) {
  const start = new Date(event.startDate);
  const end = effectiveEnd(start, new Date(event.endDate ?? event.startDate));
  return { opensAt: new Date(start.getTime() - TIME_MARGIN_MS), closesAt: new Date(end.getTime() + TIME_MARGIN_MS) };
}

/**
 * Checks that the position and time allow checking in to the event.
 * Returns the distance (in meters, rounded) or throws a 422 error with a stable code.
 */
export function verifyCheckIn(event, position, now = new Date()) {
  const { opensAt, closesAt } = checkInWindow(event);
  if (now < opensAt) throw rejected('L’esdeveniment encara no ha començat', 'CHECK_IN_OUTSIDE_TIME_WINDOW');
  if (now > closesAt) throw rejected('L’esdeveniment ja ha acabat', 'CHECK_IN_OUTSIDE_TIME_WINDOW');

  const [lng, lat] = event.location?.coordinates ?? [];
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw rejected('Aquest esdeveniment no té ubicació i no s’hi pot fer check-in', 'CHECK_IN_NO_LOCATION');
  }
  if (position.accuracy !== undefined && position.accuracy > MAX_ACCURACY_METERS) {
    throw rejected(`La ubicació no és prou precisa (cal menys de ${MAX_ACCURACY_METERS} m)`, 'CHECK_IN_LOW_ACCURACY');
  }
  const distance = Math.round(distanceMeters(position, { lat, lng }));
  if (distance > CHECK_IN_RADIUS_METERS) {
    throw rejected(`Ets a ${distance} m de l’esdeveniment; cal ser a menys de ${CHECK_IN_RADIUS_METERS} m`, 'CHECK_IN_TOO_FAR');
  }
  return distance;
}
