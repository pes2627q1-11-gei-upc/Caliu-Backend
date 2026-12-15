import mongoose from 'mongoose';

const { Schema } = mongoose;

// Nearby event notifications already sent (#401). They are reserved before sending them.
//
// NearbyDigest: one per person and Barcelona day. The unique index guarantees at most one notification per day, even if
// the task runs several times or in two instances at once. It deletes itself after 2 days.
const nearbyDigestSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  sentAt: { type: Date, required: true },
});
nearbyDigestSchema.index({ userId: 1, day: 1 }, { unique: true });
nearbyDigestSchema.index({ sentAt: 1 }, { expireAfterSeconds: 2 * 24 * 60 * 60 });

// NearbyEventNotice: each event named in a notification, so it is not repeated to the same person. It deletes itself
// after 60 days: the event is no longer new.
const nearbyEventNoticeSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
  sentAt: { type: Date, required: true },
});
nearbyEventNoticeSchema.index({ userId: 1, eventId: 1 }, { unique: true });
nearbyEventNoticeSchema.index({ sentAt: 1 }, { expireAfterSeconds: 60 * 24 * 60 * 60 });

export const NearbyDigest = mongoose.model('NearbyDigest', nearbyDigestSchema, 'resumsPropers');
export const NearbyEventNotice = mongoose.model('NearbyEventNotice', nearbyEventNoticeSchema, 'avisosPropers');
