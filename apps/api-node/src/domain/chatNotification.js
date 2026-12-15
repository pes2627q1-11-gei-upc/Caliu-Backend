import { localizeEvent } from './eventTranslation.js';

// Push notification for a new message in an event chat (#401, HU 20). Pure logic (does not touch the database).

// At most one notification per person and chat every CHAT_NOTIFICATION_COOLDOWN_MS: a lively conversation must not
// flood the phone with notifications. Messages within this interval are seen when opening the chat.
export const CHAT_NOTIFICATION_COOLDOWN_MS = 5 * 60 * 1000;
// Characters of the message shown in the notification.
export const CHAT_SNIPPET_LENGTH = 100;

const TEXTS = {
  ca: { title: 'Xat de l’esdeveniment', someone: 'Algú' },
  es: { title: 'Chat del evento', someone: 'Alguien' },
  en: { title: 'Event chat', someone: 'Someone' },
};

// Snippet of the message on a single line, cut by characters (an emoji counts as one) with «…» if it is longer.
export function chatSnippet(text) {
  const characters = [...text.split(/\s+/).filter(Boolean).join(' ')];
  if (characters.length <= CHAT_SNIPPET_LENGTH) return characters.join('');
  return `${characters.slice(0, CHAT_SNIPPET_LENGTH).join('').trimEnd()}…`;
}

// Notification text in the recipient's language (ca by default): the event title (translated if the translation
// is current, as in the API) and «author: message snippet».
export function chatNotificationMessage(event, sender, text, language = 'ca') {
  const lang = TEXTS[language] ? language : 'ca';
  const title = event ? localizeEvent(event, lang).title : null;
  return {
    title: title || TEXTS[lang].title,
    body: `${sender.username || TEXTS[lang].someone}: ${chatSnippet(text)}`,
  };
}
