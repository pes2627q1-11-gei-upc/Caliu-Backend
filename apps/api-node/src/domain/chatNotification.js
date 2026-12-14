import { localizeEvent } from './eventTranslation.js';

// Avís push d'un missatge nou al xat d'un esdeveniment (#401, HU 20). Lògica pura (no toca la base de dades).

// Com a molt un avís per persona i xat cada CHAT_NOTIFICATION_COOLDOWN_MS: una conversa animada no ha d'omplir el
// mòbil d'avisos. Els missatges d'aquest interval es veuen en obrir el xat.
export const CHAT_NOTIFICATION_COOLDOWN_MS = 5 * 60 * 1000;
// Caràcters del missatge que es mostren a l'avís.
export const CHAT_SNIPPET_LENGTH = 100;

const TEXTS = {
  ca: { title: 'Xat de l’esdeveniment', someone: 'Algú' },
  es: { title: 'Chat del evento', someone: 'Alguien' },
  en: { title: 'Event chat', someone: 'Someone' },
};

// Fragment del missatge en una sola línia, tallat per caràcters (un emoji compta com un) amb «…» si és més llarg.
export function chatSnippet(text) {
  const characters = [...text.split(/\s+/).filter(Boolean).join(' ')];
  if (characters.length <= CHAT_SNIPPET_LENGTH) return characters.join('');
  return `${characters.slice(0, CHAT_SNIPPET_LENGTH).join('').trimEnd()}…`;
}

// Text de l'avís en l'idioma de qui el rep (ca per defecte): el títol de l'esdeveniment (traduït si la traducció
// és vigent, com a l'API) i «autor: fragment del missatge».
export function chatNotificationMessage(event, sender, text, language = 'ca') {
  const lang = TEXTS[language] ? language : 'ca';
  const title = event ? localizeEvent(event, lang).title : null;
  return {
    title: title || TEXTS[lang].title,
    body: `${sender.username || TEXTS[lang].someone}: ${chatSnippet(text)}`,
  };
}
