import { localParts, localToUtc } from './localTime.js';
import { localizeEvent } from './eventTranslation.js';

// Recordatori dels esdeveniments marcats amb «Hi aniré» (#271, HU 20).
//
// Hora d'inici: `startDate` si porta hora; si no (la font dona gairebé sempre les 00:00), el camp `hour` que la
// ingesta extreu de l'horari ("a les 19 h"), en hora de Barcelona. Si no se'n sap l'hora, l'acte és «de dia sencer».
//   - Amb hora: el recordatori surt REMINDER_LEAD_MINUTES abans de començar.
//   - De dia sencer: surt a les ALL_DAY_REMINDER_HOUR del mateix dia («és avui»).
// Un recordatori es pot enviar des d'aquesta hora fins que comença l'acte (o s'acaba el dia, si no té hora): si el
// servidor estava adormit, s'envia en despertar mentre encara sigui útil.
export const REMINDER_LEAD_MINUTES = 60;
export const ALL_DAY_REMINDER_HOUR = 9;
const MINUTE_MS = 60 * 1000;

export function reminderSchedule(event) {
  const start = new Date(event.startDate);
  const day = localParts(start);
  const date = [day.year, day.month, day.day];
  const hasTime = day.hour !== 0 || day.minute !== 0;
  const hour = Number.isInteger(event.hour) && event.hour >= 0 && event.hour < 24 ? event.hour : null;
  if (hasTime || hour !== null) {
    const startsAt = hasTime ? start : localToUtc(...date, hour);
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

const TEXTS = {
  ca: { title: 'Hi aniràs aviat', timed: (title, time) => `«${title}» comença a les ${time}.`, allDay: (title) => `«${title}» és avui.` },
  es: { title: 'Irás pronto', timed: (title, time) => `«${title}» empieza a las ${time}.`, allDay: (title) => `«${title}» es hoy.` },
  en: { title: 'Coming up soon', timed: (title, time) => `“${title}” starts at ${time}.`, allDay: (title) => `“${title}” is today.` },
};

// Text de la notificació en l'idioma de l'usuari (ca per defecte), amb el títol traduït si la traducció és vigent
// (la mateixa regla que l'API, vegeu domain/eventTranslation.js).
export function reminderMessage(event, language = 'ca') {
  const lang = TEXTS[language] ? language : 'ca';
  const texts = TEXTS[lang];
  const { title } = localizeEvent(event, lang);
  const { allDay, startsAt } = reminderSchedule(event);
  const { hour, minute } = localParts(startsAt);
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return { title: texts.title, body: allDay ? texts.allDay(title) : texts.timed(title, time) };
}
