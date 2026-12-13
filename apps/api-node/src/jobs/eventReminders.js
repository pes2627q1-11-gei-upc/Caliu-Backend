import { notificationRecipientFilter } from '../domain/settings.js';
import Event from '../models/Event.js';
import EventReminder from '../models/EventReminder.js';
import Interaction from '../models/Interaction.js';
import User from '../models/User.js';
import { REMINDER_LEAD_MINUTES, isReminderDue, reminderMessage } from '../domain/eventReminder.js';
import { accountWrite, isAccountDeleting } from '../services/accountWrites.js';
import { sendPush } from '../services/pushNotifications.js';
import { getFirebaseMessaging } from '../integrations/firebase.js';
import { runSafely } from './dailySchedule.js';

// Tasca programada del recordatori «Hi aniré» (#271, HU 20). Cada REMINDER_INTERVAL_MS busca els esdeveniments
// que han de recordar-se ara (vegeu domain/eventReminder.js) i envia una notificació push (#270) a qui hi té
// «Hi aniré» i no ha desactivat `eventReminders` a /users/me/settings. Cada persona el rep com a molt un cop.
export const REMINDER_INTERVAL_MS = 5 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const EMPTY = Object.freeze({ events: 0, reserved: 0, delivered: 0, rejected: 0, skipped: 0, errors: 0 });
const sendReminderPush = (ids, payload) => sendPush('eventReminders', ids, payload);
const pushConfigured = async () => Boolean(await getFirebaseMessaging());

/**
 * Envia els recordatoris pendents a `now`. Retorna el recompte per al log:
 *   events: esdeveniments que en tocaven; reserved: persones a qui s'ha reservat (i enviat) el recordatori;
 *   delivered / rejected: dispositius que FCM ha acceptat / rebutjat; skipped: persones sense cap dispositiu o amb recordatoris desactivats;
 *   errors: persones d'un enviament que ha fallat (p. ex. FCM no disponible).
 * Sense Firebase configurat no fa res i retorna `disabled: true`: si reservés, una instància sense Firebase (p. ex.
 * una còpia local connectada a Atlas) es quedaria recordatoris que el servidor ja no enviaria.
 * `send` i `pushEnabled` són injectables per als tests.
 */
export async function sendDueReminders(now = new Date(), { send = sendReminderPush, pushEnabled = pushConfigured } = {}) {
  if (!await pushEnabled()) return { ...EMPTY, disabled: true };
  // L'hora real pot ser fins a 24 h després de `startDate` (la mitjanit) i el recordatori, fins a 1 h abans.
  const candidates = await Event.find({
    archivedAt: null,
    startDate: { $gt: new Date(now.getTime() - 25 * HOUR_MS), $lte: new Date(now.getTime() + REMINDER_LEAD_MINUTES * 60_000) },
  }).select('title description schedule translations sourceLanguage startDate').lean();
  const due = new Map(candidates.filter((event) => isReminderDue(event, now)).map((event) => [String(event._id), event]));
  if (due.size === 0) return { ...EMPTY };

  const going = await Interaction.find({ eventId: { $in: [...due.keys()] }, type: 'going' }).select('userId eventId').lean();
  const userIds = [...new Set(going.map(({ userId }) => String(userId)))];
  // Muting a favorite only affects the same user's reminder for that event.
  const muted = await Interaction.find({
    userId: { $in: userIds }, eventId: { $in: [...due.keys()] }, type: 'favorite', notificacionsActives: false,
  }).select('userId eventId').lean();
  const mutedPairs = new Set(muted.map(({ userId, eventId }) => `${userId}:${eventId}`));
  const users = await User.find(notificationRecipientFilter('eventReminders', userIds))
    .select('settings.language').lean();
  const languageOf = new Map(users.map((user) => [String(user._id), user.settings?.language ?? 'ca']));
  // Sense cap await entre el filtre i el registre de l’escriptura: l’esborrat veu tota la reserva del lot.
  const pending = going.filter(({ userId, eventId }) =>
    languageOf.has(String(userId)) && !isAccountDeleting(userId) && !mutedPairs.has(`${userId}:${eventId}`));

  // Es reserva abans d'enviar: només s'envia a qui encara no l'havia rebut (upsert nou, gràcies a l'índex únic).
  const claimed = [];
  if (pending.length) {
    const writes = await accountWrite(pending.map(({ userId }) => userId), () => EventReminder.bulkWrite(pending.map(({ userId, eventId }) => ({
      updateOne: { filter: { userId, eventId }, update: { $setOnInsert: { sentAt: now } }, upsert: true },
    })), { ordered: false }));
    for (const index of Object.keys(writes.upsertedIds ?? {})) claimed.push(pending[Number(index)]);
  }

  // Un enviament per esdeveniment i idioma, perquè cadascú el rebi en la seva llengua.
  const groups = new Map();
  for (const { userId, eventId } of claimed) {
    const key = `${eventId}:${languageOf.get(String(userId))}`;
    if (!groups.has(key)) groups.set(key, { event: due.get(String(eventId)), language: languageOf.get(String(userId)), userIds: [] });
    groups.get(key).userIds.push(String(userId));
  }
  const result = { ...EMPTY, events: due.size, reserved: claimed.length };
  for (const { event, language, userIds } of groups.values()) {
    try {
      const sent = await send(userIds, { ...reminderMessage(event, language), data: { type: 'event_reminder', eventId: String(event._id) } });
      if (sent?.skipped) result.skipped += userIds.length; // sense dispositiu o amb recordatoris desactivats
      else {
        result.delivered += sent?.sent ?? 0;
        result.rejected += sent?.failed ?? 0;
      }
    } catch (err) {
      result.errors += userIds.length; // ja estan reservats: no es tornen a enviar (millor perdre'n un que duplicar-lo)
      console.error('No s’ha pogut enviar un recordatori «Hi aniré»', err?.name ?? 'Error');
    }
  }
  return result;
}

// Línia del log, només quan s'han reservat recordatoris: la tasca passa cada 5 minuts i un acte de dia sencer
// continua «tocant» tot el dia encara que ja s'hagi enviat.
export function describeReminders({ events, reserved, delivered, rejected, skipped, errors }) {
  if (!reserved) return null;
  return `Recordatoris «Hi aniré» — persones: ${reserved}, esdeveniments: ${events}, `
    + `dispositius lliurats a FCM: ${delivered}, dispositius rebutjats: ${rejected}, `
    + `persones sense dispositiu o amb recordatoris desactivats: ${skipped}, persones amb error d'enviament: ${errors}`;
}

/**
 * Programa la tasca: una execució immediata i després cada REMINDER_INTERVAL_MS. Retorna `stop()` i `firstRun`.
 */
export function scheduleEventReminders({ run = sendDueReminders, clock = () => new Date(), intervalMs = REMINDER_INTERVAL_MS } = {}) {
  const job = {
    run,
    clock,
    describe: describeReminders,
    errorMessage: 'Error en enviar els recordatoris «Hi aniré»:',
  };
  const firstRun = runSafely(job);
  const timer = setInterval(() => runSafely(job), intervalMs);
  // El temporitzador no ha de mantenir viu el procés per si sol.
  timer.unref();
  return { firstRun, stop: () => clearInterval(timer) };
}
