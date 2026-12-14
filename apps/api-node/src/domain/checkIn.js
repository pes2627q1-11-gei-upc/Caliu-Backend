import { httpError } from './httpError.js';
import { invalid, validateFields } from './userValidation.js';
import { localParts, localToUtc } from './localTime.js';

// Check-in amb geolocalització (#244, HU #42): l'usuari verifica que assisteix a un esdeveniment.
// Lògica pura (sense base de dades): validació del cos, distància i franja horària.

// Distància màxima a la ubicació de l'esdeveniment. Prou àmplia per a places, parcs i recintes grans.
export const CHECK_IN_RADIUS_METERS = 200;
// Precisió del GPS (radi d'incertesa que dona el dispositiu) a partir de la qual no ens en refiem.
export const MAX_ACCURACY_METERS = 100;
// Marge abans de l'inici i després de la fi (arribar d'hora, cues, allargues).
export const TIME_MARGIN_MS = 30 * 60 * 1000;

const EARTH_RADIUS_METERS = 6_371_008.8;

// Codis estables perquè l'app pugui reaccionar sense dependre del text (#143).
const rejected = (message, code) => httpError(422, message, code);

function readNumber(body, field, min, max) {
  const value = body[field];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw invalid(`"${field}" ha de ser un número entre ${min} i ${max}`);
  }
  return value;
}

// Cos de la petició: { lat, lng, accuracy? }. "accuracy" és el radi d'incertesa en metres que dona el GPS.
export function parseCheckInBody(body) {
  validateFields(body, ['lat', 'lng', 'accuracy']);
  const position = { lat: readNumber(body, 'lat', -90, 90), lng: readNumber(body, 'lng', -180, 180) };
  if (body.accuracy !== undefined) position.accuracy = readNumber(body, 'accuracy', 0, 100_000);
  return position;
}

const toRadians = (degrees) => (degrees * Math.PI) / 180;

// Distància ortodròmica (fórmula de Haversine) entre dos punts { lat, lng }, en metres.
export function distanceMeters(a, b) {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Fi real de l'esdeveniment (#397). Les dades de l'agenda solen portar la fi a les 23:59:59 de l'últim dia i es fa
// servir tal qual. Però no sempre n'hi ha una de vàlida, i llavors l'esdeveniment acabaria en començar:
//   - Fi a les 00:00 en hora de Barcelona: és una data sense hora i l'esdeveniment dura tot aquell dia, com a l'app
//     (eventHasEnded a lib/data/event_when.dart), que mostra el botó de check-in fins llavors.
//   - Sense fi, o no posterior a l'inici: no se sap quant dura, i s'admet fins al final del dia en què comença.
function effectiveEnd(start, end) {
  const hasDuration = end > start;
  const day = localParts(hasDuration ? end : start);
  const dateOnly = day.hour === 0 && day.minute === 0 && day.second === 0;
  if (hasDuration && !dateOnly) return end;
  return localToUtc(day.year, day.month, day.day + 1);
}

// Franja en què s'admet el check-in: de TIME_MARGIN_MS abans de l'inici a TIME_MARGIN_MS després de la fi. Les dades
// de l'agenda porten l'inici a les 00:00 i la fi a les 23:59:59 de l'últim dia, de manera que la franja cobreix tots
// els dies de l'esdeveniment.
export function checkInWindow(event) {
  const start = new Date(event.startDate);
  const end = effectiveEnd(start, new Date(event.endDate ?? event.startDate));
  return { opensAt: new Date(start.getTime() - TIME_MARGIN_MS), closesAt: new Date(end.getTime() + TIME_MARGIN_MS) };
}

/**
 * Comprova que la posició i el moment permeten fer check-in a l'esdeveniment.
 * Retorna la distància (en metres, arrodonida) o llança un error 422 amb un codi estable.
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
