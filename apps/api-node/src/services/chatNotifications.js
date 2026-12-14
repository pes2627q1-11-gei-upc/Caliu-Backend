import { CHAT_NOTIFICATION_COOLDOWN_MS, chatNotificationMessage } from '../domain/chatNotification.js';
import { roomMemberIds } from '../domain/eventMessage.js';
import { notificationRecipientFilter } from '../domain/settings.js';
import { getFirebaseMessaging } from '../integrations/firebase.js';
import ChatNotification from '../models/ChatNotification.js';
import Event from '../models/Event.js';
import User from '../models/User.js';
import { accountWrite, isAccountDeleting } from './accountWrites.js';
import { sendPush } from './pushNotifications.js';

// Avís push dels missatges nous del xat d'un esdeveniment (#401, HU 20). En rep un cada membre de la sala (vegeu
// domain/eventMessage.js) excepte l'autor, si no ha desactivat `chatMessages` a /users/me/settings i no n'ha rebut
// cap altre del mateix xat en els últims CHAT_NOTIFICATION_COOLDOWN_MS.

const sendChatPush = (ids, payload) => sendPush('chatMessages', ids, payload);
const pushConfigured = async () => Boolean(await getFirebaseMessaging());
// Només el tipus d'error: el missatge podria incloure dades dels usuaris o del xat.
const logFailure = (err) => console.error('No s’ha pogut avisar d’un missatge del xat', err?.name ?? 'Error');

// Reserva l'avís de cada persona: només si no n'ha rebut cap del xat en l'interval. Si en té un de recent, el
// filtre no hi coincideix, l'upsert intenta crear-ne un altre i l'índex únic ho impedeix (E11000).
async function claimRecipients(userIds, eventId, now) {
  const since = new Date(now.getTime() - CHAT_NOTIFICATION_COOLDOWN_MS);
  const claims = await accountWrite(userIds, () => Promise.all(userIds.map(async (userId) => {
    try {
      await ChatNotification.updateOne(
        { userId, eventId, sentAt: { $lte: since } },
        { $set: { sentAt: now } },
        { upsert: true },
      );
      return userId;
    } catch (err) {
      if (err?.code === 11000) return null;
      throw err;
    }
  })));
  return claims.filter(Boolean);
}

/**
 * Avisa del missatge `message` (format de l'API) als altres membres de la sala de `eventId`. No llança mai: el
 * missatge ja està desat i difós, i un error aquí només es registra. Retorna el recompte per als tests:
 *   recipients: persones reservades; sent / failed: dispositius acceptats / rebutjats per FCM; skipped: persones
 *   sense dispositiu. Sense Firebase configurat no fa res (`disabled: true`), com el recordatori «Hi aniré».
 * `send`, `pushEnabled` i `now` són injectables per als tests.
 */
export async function notifyChatMessage(eventId, message, { now = new Date(), send = sendChatPush, pushEnabled = pushConfigured } = {}) {
  const result = { recipients: 0, sent: 0, failed: 0, skipped: 0 };
  try {
    if (!await pushEnabled()) return { ...result, disabled: true };
    const authorId = String(message.sender.id);
    const memberIds = (await roomMemberIds(eventId)).map(String)
      .filter((id) => id !== authorId && !isAccountDeleting(id));
    if (!memberIds.length) return result;
    const users = await User.find(notificationRecipientFilter('chatMessages', memberIds)).select('settings.language').lean();
    const languageOf = new Map(users.map((user) => [String(user._id), user.settings?.language ?? 'ca']));
    if (!languageOf.size) return result;

    const claimed = await claimRecipients([...languageOf.keys()], eventId, now);
    result.recipients = claimed.length;
    if (!claimed.length) return result;

    // Un enviament per idioma, perquè cadascú vegi el títol de l'esdeveniment en la seva llengua.
    const event = await Event.findById(eventId).select('title sourceLanguage translations').lean();
    const groups = new Map();
    for (const userId of claimed) {
      const language = languageOf.get(userId);
      if (!groups.has(language)) groups.set(language, []);
      groups.get(language).push(userId);
    }
    for (const [language, userIds] of groups) {
      const sent = await send(userIds, {
        ...chatNotificationMessage(event, message.sender, message.text, language),
        data: { type: 'event_chat', eventId: String(eventId) },
      });
      if (sent?.skipped) result.skipped += userIds.length;
      else {
        result.sent += sent?.sent ?? 0;
        result.failed += sent?.failed ?? 0;
      }
    }
    return result;
  } catch (err) {
    logFailure(err);
    return { ...result, error: true };
  }
}

// Per a qui publica el missatge (REST i WebSocket): envia l'avís sense esperar-lo, perquè l'enviament a FCM no
// retardi la resposta. notifyChatMessage ja no llança; el `.catch` només és una salvaguarda.
export function queueChatNotification(eventId, message) {
  notifyChatMessage(eventId, message).catch(logFailure);
}
