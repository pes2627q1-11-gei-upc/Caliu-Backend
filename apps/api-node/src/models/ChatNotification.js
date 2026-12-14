import mongoose from 'mongoose';
import { CHAT_NOTIFICATION_COOLDOWN_MS } from '../domain/chatNotification.js';

const { Schema } = mongoose;

// Últim avís push d'un xat d'esdeveniment que ha rebut cada persona (#401). L'índex únic (usuari, esdeveniment)
// fa que dos missatges alhora no en reservin dos: es reserva abans d'enviar-lo (vegeu services/chatNotifications.js).
// Passat l'interval ja no serveix per a res i s'esborra sol (TTL).
const chatNotificationSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
  sentAt: { type: Date, required: true },
});

chatNotificationSchema.index({ userId: 1, eventId: 1 }, { unique: true });
chatNotificationSchema.index({ sentAt: 1 }, { expireAfterSeconds: CHAT_NOTIFICATION_COOLDOWN_MS / 1000 });

export default mongoose.model('ChatNotification', chatNotificationSchema, 'avisosXat');
