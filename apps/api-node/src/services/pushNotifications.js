import User from '../models/User.js';
import { notificationRecipientFilter } from '../domain/settings.js';
import DeviceToken from '../models/DeviceToken.js';
import { getFirebaseMessaging } from '../integrations/firebase.js';

// FCM accepts at most 500 tokens per send.
export const FCM_BATCH_SIZE = 500;
// FCM errors meaning the token is no longer valid (app uninstalled, expired token...): it is deleted.
const STALE_TOKEN_ERRORS = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

/**
 * Sends a push notification to all the devices of the given users (#270). Used by the tasks that
 * send notifications, like the «Hi aniré» events reminder (#271).
 *   notification: { title, body } and, optionally, data: { key: value } (FCM only accepts text values).
 * Returns { sent, failed, removed } or { skipped: true } if Firebase is not configured or there are no devices.
 * Tokens that FCM rejects as invalid are deleted.
 */
export async function sendPush(category, userIds, { title, body, data = {} }, options = {}) {
  if (userIds.length === 0) return { skipped: true };
  const messaging = 'messaging' in options ? options.messaging : await getFirebaseMessaging();
  if (!messaging) return { skipped: true };
  // The preference may have changed since the producer selected the recipients.
  const allowed = await User.distinct('_id', notificationRecipientFilter(category, userIds));
  if (!allowed.length) return { skipped: true };
  const devices = await DeviceToken.find({ userId: { $in: allowed } }).select('token').lean();
  if (devices.length === 0) return { skipped: true };
  const tokens = devices.map(({ token }) => token);
  const payload = {
    notification: { title, body },
    data: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, String(value)])),
  };
  const result = { sent: 0, failed: 0, removed: 0 };
  const stale = [];
  for (let start = 0; start < tokens.length; start += FCM_BATCH_SIZE) {
    const batch = tokens.slice(start, start + FCM_BATCH_SIZE);
    const { successCount, failureCount, responses } = await messaging.sendEachForMulticast({ ...payload, tokens: batch });
    result.sent += successCount;
    result.failed += failureCount;
    responses.forEach((response, index) => {
      if (!response.success && STALE_TOKEN_ERRORS.has(response.error?.code)) stale.push(batch[index]);
    });
  }
  if (stale.length) result.removed = (await DeviceToken.deleteMany({ token: { $in: stale } })).deletedCount;
  return result;
}
