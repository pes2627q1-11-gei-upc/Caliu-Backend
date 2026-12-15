import { localParts, localToUtc } from './localTime.js';
import { localizeEvent } from './eventTranslation.js';

// Reminder for events marked with «Hi aniré» (#271, HU 20).
//
// Start time, in Barcelona time: that of `startDate` if it has one; if not (the source almost always gives 00:00),
// the hour and minutes of the `schedule` text saved by ingestion ("A les 21.30 h"). It is read from the saved text
// because ingestion does not store the time separately, and this way it also works for existing documents. If the time
// is unknown, the event is «all-day».
//   - With a time: the reminder goes out REMINDER_LEAD_MINUTES before it starts.
//   - All-day: it goes out at ALL_DAY_REMINDER_HOUR on the same day («it's today»).
// A reminder can be sent from that time until the event starts (or the day ends, if it has no time): if the
// server was asleep, it is sent on waking up while it is still useful.
//
// Also, the day before (#404) a second notification goes out at DAY_BEFORE_REMINDER_HOUR («Demà: …»), until midnight.
// Each type is sent at most once per person and event (see models/EventReminder.js).
export const REMINDER_LEAD_MINUTES = 60;
export const ALL_DAY_REMINDER_HOUR = 9;
export const DAY_BEFORE_REMINDER_HOUR = 18;
export const REMINDER_KINDS = Object.freeze(['same_day', 'day_before']);
const MINUTE_MS = 60 * 1000;

// The same rule as ingestion (hourFromSchedule in docs/atlas/daily_agenda_sync.js), but with minutes: the schedule
// must START with the time ("A les 21.30 h", "21:30 h", "A partir de les 18 h"); "De 10 a 14 h" is an opening
// schedule and does not count.
const SCHEDULE_START = /^\s*(?:a\s+partir\s+de\s+(?:les|la)\s+|a\s+les\s+|a\s+la\s+|a\s+l['\u2019])?(\d{1,2})(?:[.:](\d{2}))?\s*h\b/i;

export function scheduleStartTime(schedule) {
  const match = typeof schedule === 'string' ? SCHEDULE_START.exec(schedule) : null;
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  return hour < 24 && minute < 60 ? { hour, minute } : null;
}

export function reminderSchedule(event) {
  const start = new Date(event.startDate);
  const day = localParts(start);
  const date = [day.year, day.month, day.day];
  const hasTime = day.hour !== 0 || day.minute !== 0;
  const time = hasTime ? null : scheduleStartTime(event.schedule);
  if (hasTime || time) {
    const startsAt = hasTime ? start : localToUtc(...date, time.hour, time.minute);
    const remindAt = new Date(startsAt.getTime() - REMINDER_LEAD_MINUTES * MINUTE_MS);
    return { allDay: false, startsAt, remindAt, deadline: startsAt };
  }
  const nextDay = localToUtc(day.year, day.month, day.day + 1);
  return { allDay: true, startsAt: start, remindAt: localToUtc(...date, ALL_DAY_REMINDER_HOUR), deadline: nextDay };
}

export function isReminderDue(event, now) {
  const { remindAt, deadline } = reminderSchedule(event);
  return remindAt <= now && now < deadline;
}

// Day-before notification (#404): from DAY_BEFORE_REMINDER_HOUR on the day before the start (Barcelona time)
// until midnight, when it is already the day of the event and the same-day reminder is due.
export function dayBeforeSchedule(event) {
  const day = localParts(new Date(event.startDate));
  return {
    remindAt: localToUtc(day.year, day.month, day.day - 1, DAY_BEFORE_REMINDER_HOUR),
    deadline: localToUtc(day.year, day.month, day.day),
  };
}

// Reminder types due now: 'day_before', 'same_day', none or (never at once) both.
export function dueReminderKinds(event, now) {
  const { remindAt, deadline } = dayBeforeSchedule(event);
  const dayBefore = remindAt <= now && now < deadline;
  return [...(dayBefore ? ['day_before'] : []), ...(isReminderDue(event, now) ? ['same_day'] : [])];
}

const TEXTS = {
  same_day: {
    ca: { title: 'Hi aniràs aviat', timed: (title, time) => `«${title}» comença a les ${time}.`, allDay: (title) => `«${title}» és avui.` },
    es: { title: 'Irás pronto', timed: (title, time) => `«${title}» empieza a las ${time}.`, allDay: (title) => `«${title}» es hoy.` },
    en: { title: 'Coming up soon', timed: (title, time) => `“${title}” starts at ${time}.`, allDay: (title) => `“${title}” is today.` },
  },
  day_before: {
    ca: { title: 'Hi aniràs demà', timed: (title, time) => `Demà: «${title}» a les ${time}.`, allDay: (title) => `Demà: «${title}».` },
    es: { title: 'Irás mañana', timed: (title, time) => `Mañana: «${title}» a las ${time}.`, allDay: (title) => `Mañana: «${title}».` },
    en: { title: 'Coming up tomorrow', timed: (title, time) => `Tomorrow: “${title}” at ${time}.`, allDay: (title) => `Tomorrow: “${title}”.` },
  },
};

// Notification text for each type (`kind`) in the user's language (ca by default), with the title translated if the
// translation is current (the same rule as the API, see domain/eventTranslation.js).
export function reminderMessage(event, language = 'ca', kind = 'same_day') {
  const byLanguage = TEXTS[kind] ?? TEXTS.same_day;
  const lang = byLanguage[language] ? language : 'ca';
  const texts = byLanguage[lang];
  const { title } = localizeEvent(event, lang);
  const { allDay, startsAt } = reminderSchedule(event);
  const { hour, minute } = localParts(startsAt);
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return { title: texts.title, body: allDay ? texts.allDay(title) : texts.timed(title, time) };
}
