import mongoose from 'mongoose';

const { Schema } = mongoose;

export const DEVICE_PLATFORMS = Object.freeze(['android', 'ios', 'web']);
export const MAX_TOKEN_LENGTH = 4096;

// Token FCM d'un dispositiu (#270, HU 20). Un usuari en pot tenir diversos (mòbil, web...). Un token és d'un sol
// usuari: si un altre usuari inicia sessió al mateix dispositiu, el token passa a ser seu. Es guarda la sessió
// amb què s'ha registrat perquè el logout d'aquella sessió l'esborri i el dispositiu deixi de rebre notificacions.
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
