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

// Scheduled task for nearby events (#401, HU 20). Every NEARBY_INTERVAL_MS, within the NEARBY_HOURS window,
// it looks, for each user with an approximate location (PUT /users/me/location), for new events within their activity
// radius (proximitatKm, #123) and sends them at most one grouped notification per day. Events they
// already know («Hi aniré», favorites, attended) and those of previous notifications are left out. Respects
// `nearbyEvents`.
export const NEARBY_INTERVAL_MS = 60 * 60 * 1000;
// Events read per user: enough to name MAX_LISTED_EVENTS of them and count the rest.
const MAX_SCANNED_EVENTS = 50;

const EMPTY = Object.freeze({ users: 0, notified: 0, delivered: 0, rejected: 0, skipped: 0, errors: 0 });
const sendNearbyPush = (ids, payload) => sendPush('nearbyEvents', ids, payload);
const pushConfigured = async () => Boolean(await getFirebaseMessaging());

// New nearby events the user does not know yet, from soonest to latest, and how many there
// are in total (only counted separately if there are more than those read).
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

// The user still wants the notification with the location used to look up the events: while they were being queried,
// they may have deleted it (DELETE /users/me/location), changed it or disabled `nearbyEvents`.
function isStillNear(user, now) {
  return User.exists({
    _id: user._id,
    ...nearbyRecipientFilter(now),
    'approxLocation.lat': user.approxLocation.lat,
    'approxLocation.lng': user.approxLocation.lng,
  });
}

// Reserves the day's notification and the named events. false if the user already got one that day or if the location
// is no longer the same: then nothing is reserved or sent (with a new location, the next run will do it).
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
 * Sends the pending nearby event notifications at `now`. Returns the count for the log:
 *   users: users with a location checked; notified: notifications reserved (and sent); delivered / rejected: devices
 *   accepted / rejected by FCM; skipped: notifications without any device; errors: users with an error.
 * Outside NEARBY_HOURS it does nothing (`outsideHours: true`), nor without Firebase configured (`disabled: true`): if
 * it reserved, a local copy without Firebase would keep the day's notifications.
 * `send` and `pushEnabled` are injectable for tests.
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
      // It may already be reserved: it is not sent again this day (better to lose one than to duplicate it).
      result.errors += 1;
      console.error('No s’ha pogut enviar un avís d’esdeveniments propers', err?.name ?? 'Error');
    }
  }
  return result;
}

// Log line, only when someone has been notified or there have been errors.
export function describeNearbyEvents({ users, notified, delivered, rejected, skipped, errors }) {
  if (!notified && !errors) return null;
  return `Esdeveniments propers — usuaris revisats: ${users}, avisos: ${notified}, `
    + `dispositius lliurats a FCM: ${delivered}, dispositius rebutjats: ${rejected}, `
    + `avisos sense dispositiu: ${skipped}, usuaris amb error: ${errors}`;
}

/**
 * Schedules the task: an immediate run and then every NEARBY_INTERVAL_MS. Returns `stop()` and `firstRun`.
 */
export function scheduleNearbyEvents({ run = sendNearbyEvents, clock = () => new Date(), intervalMs = NEARBY_INTERVAL_MS } = {}) {
  return scheduleIntervalJob({
    run,
    clock,
    describe: describeNearbyEvents,
    errorMessage: 'Error en enviar els avisos d’esdeveniments propers:',
  }, intervalMs);
}
