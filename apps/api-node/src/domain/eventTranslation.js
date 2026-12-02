import { createHash } from 'node:crypto';

export const EVENT_LANGUAGES = ['ca', 'es', 'en'];
export const TRANSLATED_FIELDS = ['title', 'description', 'schedule'];
export const textHash = (text) => createHash('sha256').update(text ?? '', 'utf8').digest('hex');
export const originalTexts = (event) => Object.fromEntries(TRANSLATED_FIELDS.map((field) => [field, event[field] ?? '']));
export const originalHash = (event) => textHash(JSON.stringify(TRANSLATED_FIELDS.map((field) => event[field] ?? '')));

export function needsTranslation(event) {
  if (!EVENT_LANGUAGES.includes(event.sourceLanguage) || event.sourceHash !== originalHash(event)) return true;
  return EVENT_LANGUAGES.filter((lang) => lang !== event.sourceLanguage).some((lang) =>
    TRANSLATED_FIELDS.some((field) => {
      const cell = event.translations?.[lang]?.[field];
      return typeof cell?.text !== 'string' || cell.sourceHash !== textHash(event[field]);
    }));
}

// Substitució per camp; una traducció d'una versió anterior mai no es mostra.
export function localizeEvent(event, language) {
  const result = { ...event };
  if (!language || language === event.sourceLanguage) return result;
  for (const field of TRANSLATED_FIELDS) {
    const cell = event.translations?.[language]?.[field];
    if (typeof cell?.text === 'string' && cell.sourceHash === textHash(event[field])) result[field] = cell.text;
  }
  return result;
}
