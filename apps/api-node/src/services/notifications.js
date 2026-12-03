import User from '../models/User.js';
import { notificationCategories } from '../controllers/settings.controller.js';

// Punt d'entrada per als productors de notificacions. El transport rep només destinataris habilitats.
export async function sendNotification(userId, category, payload, transport) {
  if (!notificationCategories.includes(category)) throw new TypeError('Categoria desconeguda');
  const enabled = await User.exists({ _id: userId, ['settings.' + category]: { $ne: false } });
  if (!enabled) return false;
  await transport(userId, payload);
  return true;
}
