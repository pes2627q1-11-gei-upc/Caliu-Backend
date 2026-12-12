import User from '../models/User.js';
import { notificationRecipientFilter } from '../domain/settings.js';
import DeviceToken from '../models/DeviceToken.js';
import { getFirebaseMessaging } from '../integrations/firebase.js';

// FCM accepta com a màxim 500 tokens per enviament.
export const FCM_BATCH_SIZE = 500;
// Errors de FCM que volen dir que el token ja no serveix (app desinstal·lada, token caducat...): s'esborra.
const STALE_TOKEN_ERRORS = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

/**
 * Envia una notificació push a tots els dispositius dels usuaris indicats (#270). La faran servir les tasques que
 * envien notificacions, com el recordatori dels esdeveniments «Hi aniré» (#271).
 *   notification: { title, body } i, opcionalment, data: { clau: valor } (FCM només admet valors de text).
 * Retorna { sent, failed, removed } o { skipped: true } si Firebase no està configurat o no hi ha dispositius.
 * Els tokens que FCM rebutja com a no vàlids s'esborren.
 */
export async function sendPush(category, userIds, { title, body, data = {} }, options = {}) {
  if (userIds.length === 0) return { skipped: true };
  const messaging = 'messaging' in options ? options.messaging : await getFirebaseMessaging();
  if (!messaging) return { skipped: true };
  // La preferència pot haver canviat des que el productor ha seleccionat els destinataris.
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
