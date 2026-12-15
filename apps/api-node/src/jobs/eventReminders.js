import { notificationRecipientFilter } from '../domain/settings.js';
import Event from '../models/Event.js';
import EventReminder from '../models/EventReminder.js';
import Interaction from '../models/Interaction.js';
import User from '../models/User.js';
import { dayBeforeSchedule, dueReminderKinds, reminderMessage } from '../domain/eventReminder.js';
import { accountWrite, isAccountDeleting } from '../services/accountWrites.js';
import { sendPush } from '../services/pushNotifications.js';
import { getFirebaseMessaging } from '../integrations/firebase.js';
import { scheduleIntervalJob } from './dailySchedule.js';

// Scheduled task of the «Hi aniré» reminder (#271, HU 20). Every REMINDER_INTERVAL_MS it looks for the events
// that must be reminded now (see domain/eventReminder.js) and sends a push notification (#270) to those who have
// «Hi aniré» on it and have not disabled `eventReminders` in /users/me/settings. There are two types (#404): the
// day-before one and the same-day one; each person gets each type at most once per event.
export const REMINDER_INTERVAL_MS = 5 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
// Notification type of each reminder, for the app.
const NOTIFICATION_TYPES = Object.freeze({ same_day: 'event_reminder', day_before: 'event_reminder_day_before' });

const EMPTY = Object.freeze({ events: 0, reserved: 0, delivered: 0, rejected: 0, skipped: 0, errors: 0 });
const sendReminderPush = (ids, payload) => sendPush('eventReminders', ids, payload);
const pushConfigured = async () => Boolean(await getFirebaseMessaging());

// Whoever marks «Hi aniré» after the day-before notification time no longer gets it (#404): they will get the same-day
// one. Marks without a date (older than automatic dates) count as made before.
function markedBefore({ createdAt }, event) {
  return !createdAt || new Date(createdAt) <= dayBeforeSchedule(event).remindAt;
}

/**
 * Sends the pending reminders at `now`. Returns the count for the log:
 *   events: events that were due; reserved: people for whom the reminder has been reserved (and sent);
 *   delivered / rejected: devices accepted / rejected by FCM; skipped: people without any device or with reminders disabled;
 *   errors: people of a delivery that failed (e.g. FCM unavailable).
 * Without Firebase configured it does nothing and returns `disabled: true`: if it reserved, an instance without Firebase (e.g.
 * a local copy connected to Atlas) would keep reminders that the server would no longer send.
 * `send` and `pushEnabled` are injectable for tests.
 */
export async function sendDueReminders(now = new Date(), { send = sendReminderPush, pushEnabled = pushConfigured } = {}) {
  if (!await pushEnabled()) return { ...EMPTY, disabled: true };
  // The actual time can be up to 24 h after `startDate` (midnight) and the same-day reminder, up to 1 h
  // before. The day-before one goes out from 18:00 on the eve: the event can start up to 30 h later.
  const candidates = await Event.find({
    archivedAt: null,
    startDate: { $gt: new Date(now.getTime() - 25 * HOUR_MS), $lte: new Date(now.getTime() + 31 * HOUR_MS) },
  }).select('title description schedule translations sourceLanguage startDate').lean();
  const due = new Map(candidates.map((event) => [String(event._id), { event, kinds: dueReminderKinds(event, now) }])
    .filter(([, { kinds }]) => kinds.length));
  if (due.size === 0) return { ...EMPTY };

  const going = await Interaction.find({ eventId: { $in: [...due.keys()] }, type: 'going' })
    .select('userId eventId createdAt').lean();
  const userIds = [...new Set(going.map(({ userId }) => String(userId)))];
  // Muting a favorite only affects the same user's reminder for that event.
  const muted = await Interaction.find({
    userId: { $in: userIds }, eventId: { $in: [...due.keys()] }, type: 'favorite', notificacionsActives: false,
  }).select('userId eventId').lean();
  const mutedPairs = new Set(muted.map(({ userId, eventId }) => `${userId}:${eventId}`));
  const users = await User.find(notificationRecipientFilter('eventReminders', userIds))
    .select('settings.language').lean();
  const languageOf = new Map(users.map((user) => [String(user._id), user.settings?.language ?? 'ca']));
  // No await between the filter and recording the write: the deletion sees the whole batch reservation.
  const pending = going.filter(({ userId, eventId }) =>
    languageOf.has(String(userId)) && !isAccountDeleting(userId) && !mutedPairs.has(`${userId}:${eventId}`))
    .flatMap((row) => due.get(String(row.eventId)).kinds
      .filter((kind) => kind !== 'day_before' || markedBefore(row, due.get(String(row.eventId)).event))
      .map((kind) => ({ ...row, kind })));

  // Reserved before sending: it is only sent to those who had not received it yet (new upsert, thanks to the unique
  // index).
  const claimed = [];
  if (pending.length) {
    const writes = await accountWrite(pending.map(({ userId }) => userId), () => EventReminder.bulkWrite(pending.map(({ userId, eventId, kind }) => ({
      updateOne: { filter: { userId, eventId, kind }, update: { $setOnInsert: { sentAt: now } }, upsert: true },
    })), { ordered: false }));
    for (const index of Object.keys(writes.upsertedIds ?? {})) claimed.push(pending[Number(index)]);
  }

  // One delivery per event, type and language, so everyone gets it in their language.
  const groups = new Map();
  for (const { userId, eventId, kind } of claimed) {
    const language = languageOf.get(String(userId));
    const key = `${eventId}:${kind}:${language}`;
    if (!groups.has(key)) groups.set(key, { event: due.get(String(eventId)).event, kind, language, userIds: [] });
    groups.get(key).userIds.push(String(userId));
  }
  const result = { ...EMPTY, events: due.size, reserved: claimed.length };
  for (const { event, kind, language, userIds } of groups.values()) {
    try {
      const sent = await send(userIds, {
        ...reminderMessage(event, language, kind),
        data: { type: NOTIFICATION_TYPES[kind], eventId: String(event._id) },
      });
      if (sent?.skipped) result.skipped += userIds.length; // without a device or with reminders disabled
      else {
        result.delivered += sent?.sent ?? 0;
        result.rejected += sent?.failed ?? 0;
      }
    } catch (err) {
      result.errors += userIds.length; // they are already reserved: they are not sent again (better to lose one than to
                                       // duplicate it)
      console.error('No s’ha pogut enviar un recordatori «Hi aniré»', err?.name ?? 'Error');
    }
  }
  return result;
}

// Log line, only when reminders have been reserved: the task runs every 5 minutes and an all-day event
// keeps being «due» all day even if it has already been sent.
export function describeReminders({ events, reserved, delivered, rejected, skipped, errors }) {
  if (!reserved) return null;
  return `Recordatoris «Hi aniré» — persones: ${reserved}, esdeveniments: ${events}, `
    + `dispositius lliurats a FCM: ${delivered}, dispositius rebutjats: ${rejected}, `
    + `persones sense dispositiu o amb recordatoris desactivats: ${skipped}, persones amb error d'enviament: ${errors}`;
}

/**
 * Schedules the task: an immediate run and then every REMINDER_INTERVAL_MS. Returns `stop()` and `firstRun`.
 */
export function scheduleEventReminders({ run = sendDueReminders, clock = () => new Date(), intervalMs = REMINDER_INTERVAL_MS } = {}) {
  return scheduleIntervalJob({
    run,
    clock,
    describe: describeReminders,
    errorMessage: 'Error en enviar els recordatoris «Hi aniré»:',
  }, intervalMs);
}
