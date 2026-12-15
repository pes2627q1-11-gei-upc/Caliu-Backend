import mongoose from 'mongoose';
import { cleanMessageText } from '../domain/eventMessage.js';

const { Schema } = mongoose;

// Text message of an event chat (#256, HU 64). It belongs to the room (XatEsdeveniment) and stores
// only the sender identifier: the public profile (username, avatar) is read from User when showing it.
// Soft delete (#266, HU 65): the author deletes it, the document is kept with `deletedAt` and its text is removed.
const missatgeEsdevenimentSchema = new Schema(
  {
    xatId: { type: Schema.Types.ObjectId, ref: 'XatEsdeveniment', required: true },
    senderId: { type: Schema.Types.ObjectId, ref: 'User', required() { return !this.deletedAt; } },
    text: {
      type: String,
      required() { return !this.deletedAt; },
      validate: { validator: (value) => cleanMessageText(value) === value, message: 'Text del missatge no vàlid' },
    },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// A room's history from most recent to oldest, with _id as tiebreaker (pagination, #257).
missatgeEsdevenimentSchema.index({ xatId: 1, createdAt: -1, _id: -1 });

export default mongoose.model('MissatgeEsdeveniment', missatgeEsdevenimentSchema, 'missatgesEsdeveniment');
