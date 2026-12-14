import { localParts, localToUtc } from './localTime.js';
import { localizeEvent } from './eventTranslation.js';

// Recordatori dels esdeveniments marcats amb «Hi aniré» (#271, HU 20).
//
// Hora d'inici, en hora de Barcelona: la de `startDate` si en porta; si no (la font dona gairebé sempre les 00:00),
// l'hora i els minuts del text `schedule` que desa la ingesta ("A les 21.30 h"). Es llegeix del text desat perquè la
// ingesta no guarda l'hora a part, i així val també per als documents que ja hi ha. Si no se'n sap l'hora, l'acte és
// «de dia sencer».
//   - Amb hora: el recordatori surt REMINDER_LEAD_MINUTES abans de començar.
//   - De dia sencer: surt a les ALL_DAY_REMINDER_HOUR del mateix dia («és avui»).
// Un recordatori es pot enviar des d'aquesta hora fins que comença l'acte (o s'acaba el dia, si no té hora): si el
// servidor estava adormit, s'envia en despertar mentre encara sigui útil.
//
// A més, el dia abans (#404) surt un segon avís a les DAY_BEFORE_REMINDER_HOUR («Demà: …»), fins a la mitjanit. Cada
// tipus es recorda com a molt un cop per persona i acte (vegeu models/EventReminder.js).
export const REMINDER_LEAD_MINUTES = 60;
export const ALL_DAY_REMINDER_HOUR = 9;
export const DAY_BEFORE_REMINDER_HOUR = 18;
export const REMINDER_KINDS = Object.freeze(['same_day', 'day_before']);
const MINUTE_MS = 60 * 1000;

// La mateixa regla que la ingesta (hourFromSchedule a docs/atlas/daily_agenda_sync.js), però amb els minuts: l'horari
// ha de COMENÇAR amb l'hora ("A les 21.30 h", "21:30 h", "A partir de les 18 h"); "De 10 a 14 h" és un horari
// d'obertura i no compta.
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

// Avís del dia abans (#404): des de les DAY_BEFORE_REMINDER_HOUR del dia anterior a l'inici (hora de Barcelona)
// fins a la mitjanit, quan ja és el dia de l'acte i en toca el recordatori del mateix dia.
export function dayBeforeSchedule(event) {
  const day = localParts(new Date(event.startDate));
  return {
    remindAt: localToUtc(day.year, day.month, day.day - 1, DAY_BEFORE_REMINDER_HOUR),
    deadline: localToUtc(day.year, day.month, day.day),
  };
}

// Tipus de recordatori que toquen ara: 'day_before', 'same_day', cap o (mai alhora) tots dos.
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

// Text de la notificació de cada tipus (`kind`) en l'idioma de l'usuari (ca per defecte), amb el títol traduït si la
// traducció és vigent (la mateixa regla que l'API, vegeu domain/eventTranslation.js).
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
