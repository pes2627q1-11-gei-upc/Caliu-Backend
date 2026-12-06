import Event from '../models/Event.js';
import EventReminder from '../models/EventReminder.js';
import Interaction from '../models/Interaction.js';
import User from '../models/User.js';
import { REMINDER_LEAD_MINUTES, isReminderDue, reminderMessage } from '../domain/eventReminder.js';
import { sendPush } from '../services/pushNotifications.js';
import { runSafely } from './dailySchedule.js';

// Tasca programada del recordatori «Hi aniré» (#271, HU 20). Cada REMINDER_INTERVAL_MS busca els esdeveniments
// que han de recordar-se ara (vegeu domain/eventReminder.js) i envia una notificació push (#270) a qui hi té
// «Hi aniré» i no ha desactivat `eventReminders` a /users/me/settings. Cada persona el rep com a molt un cop.
export const REMINDER_INTERVAL_MS = 5 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Envia els recordatoris pendents a `now`. Retorna { events, reminders, failed }: esdeveniments que en tocaven,
 * recordatoris reservats per enviar i grups (esdeveniment, idioma) que no s'han pogut enviar.
 * `send` és sendPush (injectable per als tests).
 */
export async function sendDueReminders(now = new Date(), { send = sendPush } = {}) {
  // L'hora real pot ser fins a 24 h després de `startDate` (la mitjanit) i el recordatori, fins a 1 h abans.
  const candidates = await Event.find({
    archivedAt: null,
    startDate: { $gt: new Date(now.getTime() - 25 * HOUR_MS), $lte: new Date(now.getTime() + REMINDER_LEAD_MINUTES * 60_000) },
  }).select('title description schedule translations sourceLanguage startDate hour').lean();
  const due = new Map(candidates.filter((event) => isReminderDue(event, now)).map((event) => [String(event._id), event]));
  if (due.size === 0) return { events: 0, reminders: 0, failed: 0 };

  const going = await Interaction.find({ eventId: { $in: [...due.keys()] }, type: 'going' }).select('userId eventId').lean();
  const users = await User.find({ _id: { $in: [...new Set(going.map(({ userId }) => String(userId)))] }, 'settings.eventReminders': { $ne: false } })
    .select('settings.language').lean();
  const languageOf = new Map(users.map((user) => [String(user._id), user.settings?.language ?? 'ca']));
  const pending = going.filter(({ userId }) => languageOf.has(String(userId)));

  // Es reserva abans d'enviar: només s'envia a qui encara no l'havia rebut (upsert nou, gràcies a l'índex únic).
  const claimed = [];
  if (pending.length) {
    const result = await EventReminder.bulkWrite(pending.map(({ userId, eventId }) => ({
      updateOne: { filter: { userId, eventId }, update: { $setOnInsert: { sentAt: now } }, upsert: true },
    })), { ordered: false });
    for (const index of Object.keys(result.upsertedIds ?? {})) claimed.push(pending[Number(index)]);
  }

  // Un enviament per esdeveniment i idioma, perquè cadascú el rebi en la seva llengua.
  const groups = new Map();
  for (const { userId, eventId } of claimed) {
    const key = `${eventId}:${languageOf.get(String(userId))}`;
    if (!groups.has(key)) groups.set(key, { event: due.get(String(eventId)), language: languageOf.get(String(userId)), userIds: [] });
    groups.get(key).userIds.push(String(userId));
  }
  let failed = 0;
  for (const { event, language, userIds } of groups.values()) {
    try {
      await send(userIds, { ...reminderMessage(event, language), data: { type: 'event_reminder', eventId: String(event._id) } });
    } catch (err) {
      failed += 1; // ja estan reservats: no es tornen a enviar (millor perdre'n un que duplicar-lo)
      console.error('No s’ha pogut enviar un recordatori «Hi aniré»', err?.name ?? 'Error');
    }
  }
  return { events: due.size, reminders: claimed.length, failed };
}

/**
 * Programa la tasca: una execució immediata i després cada REMINDER_INTERVAL_MS. Retorna `stop()` i `firstRun`.
 */
export function scheduleEventReminders({ run = sendDueReminders, clock = () => new Date(), intervalMs = REMINDER_INTERVAL_MS } = {}) {
  const job = {
    run,
    clock,
    // Cada 5 minuts: només es registra quan hi ha hagut recordatoris per enviar.
    describe: ({ events, reminders, failed }) => (events
      ? `Recordatoris «Hi aniré»: ${reminders} enviats de ${events} esdeveniments${failed ? `, ${failed} enviaments fallits` : ''}`
      : null),
    errorMessage: 'Error en enviar els recordatoris «Hi aniré»:',
  };
  const firstRun = runSafely(job);
  const timer = setInterval(() => runSafely(job), intervalMs);
  // El temporitzador no ha de mantenir viu el procés per si sol.
  timer.unref();
  return { firstRun, stop: () => clearInterval(timer) };
}
