import mongoose from 'mongoose';
import { REMINDER_KINDS } from '../domain/eventReminder.js';

const { Schema } = mongoose;

// «Hi aniré» reminder already sent (#271, HU 20). The unique index (user, event, type) guarantees that each
// person gets each type at most once, even if the task runs several times or in two instances at once. It is
// reserved before sending it. Records delete themselves after 60 days (TTL): the event has already passed.
const eventReminderSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
  sentAt: { type: Date, required: true },
  // Reminder type (#404): the same-day one or the day-before one. Older records do not have it and are
  // same-day ones (see config/eventReminderIndexes.js).
  kind: { type: String, enum: REMINDER_KINDS, required: true, default: 'same_day' },
});

// One of each type per person and event.
eventReminderSchema.index({ userId: 1, eventId: 1, kind: 1 }, { unique: true });
eventReminderSchema.index({ sentAt: 1 }, { expireAfterSeconds: 60 * 24 * 60 * 60 });

export default mongoose.model('EventReminder', eventReminderSchema, 'recordatorisEnviats');
