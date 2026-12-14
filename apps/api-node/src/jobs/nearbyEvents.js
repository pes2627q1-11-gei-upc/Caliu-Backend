import {
  MAX_LISTED_EVENTS, isNearbyHour, nearbyDay, nearbyEventFilter, nearbyMessage, nearbyRecipientFilter,
} from '../domain/nearbyEvents.js';
import { activityRadiusKm } from '../domain/recommendationScore.js';
import { getFirebaseMessaging } from '../integrations/firebase.js';
import Event from '../models/Event.js';
import Interaction from '../models/Interaction.js';
import { NearbyDigest, NearbyEventNotice } from '../models/NearbyNotification.js';
import User from '../models/User.js';
import { accountWrite, isAccountDeleting } from '../services/accountWrites.js';
import { sendPush } from '../services/pushNotifications.js';
import { scheduleIntervalJob } from './dailySchedule.js';

// Tasca programada dels esdeveniments propers (#401, HU 20). Cada NEARBY_INTERVAL_MS, dins de la franja NEARBY_HOURS,
// busca per a cada usuari amb ubicació aproximada (PUT /users/me/location) els esdeveniments nous dins del seu radi
// d'activitat (proximitatKm, #123) i li envia com a molt un avís agrupat al dia. No hi surten els esdeveniments que
// ja coneix («Hi aniré», preferits, assistits) ni els d'avisos anteriors. Respecta `nearbyEvents`.
export const NEARBY_INTERVAL_MS = 60 * 60 * 1000;
// Esdeveniments que es llegeixen per usuari: prou per anomenar-ne MAX_LISTED_EVENTS i comptar la resta.
const MAX_SCANNED_EVENTS = 50;

const EMPTY = Object.freeze({ users: 0, notified: 0, delivered: 0, rejected: 0, skipped: 0, errors: 0 });
const sendNearbyPush = (ids, payload) => sendPush('nearbyEvents', ids, payload);
const pushConfigured = async () => Boolean(await getFirebaseMessaging());

// Esdeveniments nous a prop que l'usuari encara no coneix, del més proper en el temps al més llunyà, i quants n'hi
// ha en total (només es compten a part si n'hi ha més dels que es llegeixen).
async function newEventsNear(user, now) {
  const [known, noticed] = await Promise.all([
    Interaction.distinct('eventId', { userId: user._id }),
    NearbyEventNotice.distinct('eventId', { userId: user._id }),
  ]);
  const filter = {
    ...nearbyEventFilter(user.approxLocation, activityRadiusKm(user.proximitatKm), now),
    _id: { $nin: [...known, ...noticed] },
  };
  const events = await Event.find(filter).sort({ startDate: 1, _id: 1 }).limit(MAX_SCANNED_EVENTS)
    .select('title sourceLanguage translations').lean();
  const total = events.length < MAX_SCANNED_EVENTS ? events.length : await Event.countDocuments(filter);
  return { events, total };
}

// L'usuari encara vol l'avís amb la ubicació amb què s'han buscat els esdeveniments: mentre es consultaven, pot
// haver-la esborrat (DELETE /users/me/location), canviat o desactivat `nearbyEvents`.
function isStillNear(user, now) {
  return User.exists({
    _id: user._id,
    ...nearbyRecipientFilter(now),
    'approxLocation.lat': user.approxLocation.lat,
    'approxLocation.lng': user.approxLocation.lng,
  });
}

// Reserva l'avís del dia i els esdeveniments anomenats. false si aquest dia ja n'ha rebut un o si la ubicació ja no
// és la mateixa: llavors no es reserva ni s'envia res (amb una ubicació nova, ho farà la propera execució).
async function claim(user, day, listed, now) {
  const userId = String(user._id);
  return accountWrite([userId], async () => {
    if (!await isStillNear(user, now)) return false;
    try {
      await NearbyDigest.create({ userId, day, sentAt: now });
    } catch (err) {
      if (err?.code === 11000) return false;
      throw err;
    }
    await NearbyEventNotice.bulkWrite(listed.map((event) => ({
      updateOne: { filter: { userId, eventId: event._id }, update: { $setOnInsert: { sentAt: now } }, upsert: true },
    })), { ordered: false });
    return true;
  });
}

/**
 * Envia els avisos d'esdeveniments propers pendents a `now`. Retorna el recompte per al log:
 *   users: usuaris amb ubicació revisats; notified: avisos reservats (i enviats); delivered / rejected: dispositius
 *   que FCM ha acceptat / rebutjat; skipped: avisos sense cap dispositiu; errors: usuaris amb un error.
 * Fora de NEARBY_HOURS no fa res (`outsideHours: true`), i sense Firebase configurat tampoc (`disabled: true`): si
 * reservés, una còpia local sense Firebase es quedaria els avisos del dia.
 * `send` i `pushEnabled` són injectables per als tests.
 */
export async function sendNearbyEvents(now = new Date(), { send = sendNearbyPush, pushEnabled = pushConfigured } = {}) {
  if (!isNearbyHour(now)) return { ...EMPTY, outsideHours: true };
  if (!await pushEnabled()) return { ...EMPTY, disabled: true };
  const day = nearbyDay(now);
  const done = new Set((await NearbyDigest.distinct('userId', { day })).map(String));
  const users = await User.find(nearbyRecipientFilter(now))
    .select('+approxLocation proximitatKm settings.language').lean();
  const result = { ...EMPTY, users: users.length };
  for (const user of users) {
    const userId = String(user._id);
    if (done.has(userId) || isAccountDeleting(userId)) continue;
    try {
      const { events, total } = await newEventsNear(user, now);
      if (!events.length) continue;
      const listed = events.slice(0, MAX_LISTED_EVENTS);
      if (!await claim(user, day, listed, now)) continue;
      result.notified += 1;
      const sent = await send([userId], {
        ...nearbyMessage(listed, total, user.settings?.language),
        data: { type: 'nearby_event', eventId: String(listed[0]._id) },
      });
      if (sent?.skipped) result.skipped += 1;
      else {
        result.delivered += sent?.sent ?? 0;
        result.rejected += sent?.failed ?? 0;
      }
    } catch (err) {
      // Ja pot estar reservat: no es torna a enviar aquest dia (millor perdre'n un que duplicar-lo).
      result.errors += 1;
      console.error('No s’ha pogut enviar un avís d’esdeveniments propers', err?.name ?? 'Error');
    }
  }
  return result;
}

// Línia del log, només quan s'ha avisat algú o hi ha hagut errors.
export function describeNearbyEvents({ users, notified, delivered, rejected, skipped, errors }) {
  if (!notified && !errors) return null;
  return `Esdeveniments propers — usuaris revisats: ${users}, avisos: ${notified}, `
    + `dispositius lliurats a FCM: ${delivered}, dispositius rebutjats: ${rejected}, `
    + `avisos sense dispositiu: ${skipped}, usuaris amb error: ${errors}`;
}

/**
 * Programa la tasca: una execució immediata i després cada NEARBY_INTERVAL_MS. Retorna `stop()` i `firstRun`.
 */
export function scheduleNearbyEvents({ run = sendNearbyEvents, clock = () => new Date(), intervalMs = NEARBY_INTERVAL_MS } = {}) {
  return scheduleIntervalJob({
    run,
    clock,
    describe: describeNearbyEvents,
    errorMessage: 'Error en enviar els avisos d’esdeveniments propers:',
  }, intervalMs);
}
