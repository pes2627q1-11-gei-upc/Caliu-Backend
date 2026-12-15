import { CHAT_NOTIFICATION_COOLDOWN_MS, chatNotificationMessage } from '../domain/chatNotification.js';
import { roomMemberIds } from '../domain/eventMessage.js';
import { notificationRecipientFilter } from '../domain/settings.js';
import { getFirebaseMessaging } from '../integrations/firebase.js';
import ChatNotification from '../models/ChatNotification.js';
import Event from '../models/Event.js';
import User from '../models/User.js';
import { accountWrite, isAccountDeleting } from './accountWrites.js';
import { sendPush } from './pushNotifications.js';

// Push notification of new messages in an event chat (#401, HU 20). Every room member gets one (see
// domain/eventMessage.js) except the author, if they have not disabled `chatMessages` in /users/me/settings and have
// not received any other from the same chat in the last CHAT_NOTIFICATION_COOLDOWN_MS.

const sendChatPush = (ids, payload) => sendPush('chatMessages', ids, payload);
const pushConfigured = async () => Boolean(await getFirebaseMessaging());
// Only the error type: the message could include user or chat data.
const logFailure = (err) => console.error('No s’ha pogut avisar d’un missatge del xat', err?.name ?? 'Error');

// Reserves each person's notification: only if they have not received any from the chat within the interval. If they
// have a recent one, the filter does not match it, the upsert tries to create another and the unique index prevents it
// (E11000).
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
 * Notifies the `message` (API format) to the other members of the `eventId` room. It never throws: the
 * message is already saved and broadcast, and an error here is only logged. Returns the count for tests:
 *   recipients: reserved people; sent / failed: devices accepted / rejected by FCM; skipped: people
 *   without a device. Without Firebase configured it does nothing (`disabled: true`), like the «Hi aniré» reminder.
 * `send`, `pushEnabled` and `now` are injectable for tests.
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

    // One delivery per language, so everyone sees the event title in their language.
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

// For whoever posts the message (REST and WebSocket): sends the notification without awaiting it, so the FCM delivery
// does not delay the response. notifyChatMessage no longer throws; the `.catch` is only a safeguard.
export function queueChatNotification(eventId, message) {
  notifyChatMessage(eventId, message).catch(logFailure);
}
