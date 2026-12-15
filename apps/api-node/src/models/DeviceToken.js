import mongoose from 'mongoose';

const { Schema } = mongoose;

export const DEVICE_PLATFORMS = Object.freeze(['android', 'ios', 'web']);
export const MAX_TOKEN_LENGTH = 4096;

// FCM token of a device (#270, HU 20). A user can have several (phone, web...). A token belongs to a single
// user: if another user signs in on the same device, the token becomes theirs. The session it was registered
// with is stored so that logging out of that session deletes it and the device stops receiving notifications.
const deviceTokenSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    token: { type: String, required: true, unique: true, maxlength: MAX_TOKEN_LENGTH },
    platform: { type: String, enum: DEVICE_PLATFORMS, required: true },
    sessionJti: { type: String, required: true, index: true },
    lastSeenAt: { type: Date, required: true },
  },
  { timestamps: true },
);

export default mongoose.model('DeviceToken', deviceTokenSchema, 'tokensDispositiu');
