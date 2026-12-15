import mongoose from 'mongoose';
import { CHAT_NOTIFICATION_COOLDOWN_MS } from '../domain/chatNotification.js';

const { Schema } = mongoose;

// Last push notification of an event chat that each person has received (#401). The unique index (user, event)
// prevents two simultaneous messages from reserving two: it is reserved before sending it (see
// services/chatNotifications.js). After the interval it is no longer useful and deletes itself (TTL).
const chatNotificationSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
  sentAt: { type: Date, required: true },
});

chatNotificationSchema.index({ userId: 1, eventId: 1 }, { unique: true });
chatNotificationSchema.index({ sentAt: 1 }, { expireAfterSeconds: CHAT_NOTIFICATION_COOLDOWN_MS / 1000 });

export default mongoose.model('ChatNotification', chatNotificationSchema, 'avisosXat');
