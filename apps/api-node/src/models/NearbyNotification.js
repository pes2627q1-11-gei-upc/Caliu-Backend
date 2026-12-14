import mongoose from 'mongoose';

const { Schema } = mongoose;

// Avisos d'esdeveniments propers ja enviats (#401). Es reserven abans d'enviar-los.
//
// NearbyDigest: un per persona i dia de Barcelona. L'índex únic garanteix com a molt un avís al dia, encara que la
// tasca s'executi diverses vegades o en dues instàncies alhora. S'esborra sol al cap de 2 dies.
const nearbyDigestSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  sentAt: { type: Date, required: true },
});
nearbyDigestSchema.index({ userId: 1, day: 1 }, { unique: true });
nearbyDigestSchema.index({ sentAt: 1 }, { expireAfterSeconds: 2 * 24 * 60 * 60 });

// NearbyEventNotice: cada esdeveniment anomenat en un avís, perquè no es repeteixi a la mateixa persona. S'esborra
// al cap de 60 dies: l'esdeveniment ja ha deixat de ser nou.
const nearbyEventNoticeSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
  sentAt: { type: Date, required: true },
});
nearbyEventNoticeSchema.index({ userId: 1, eventId: 1 }, { unique: true });
nearbyEventNoticeSchema.index({ sentAt: 1 }, { expireAfterSeconds: 60 * 24 * 60 * 60 });

export const NearbyDigest = mongoose.model('NearbyDigest', nearbyDigestSchema, 'resumsPropers');
export const NearbyEventNotice = mongoose.model('NearbyEventNotice', nearbyEventNoticeSchema, 'avisosPropers');
