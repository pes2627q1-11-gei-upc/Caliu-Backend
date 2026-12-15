import mongoose from 'mongoose';

const { Schema } = mongoose;

// Chat room of an event (#252, HU 63). One per event: the unique index on `eventId` guarantees it
// even if two API instances create it at once. Members are not stored here: they are those who have marked «Hi aniré»
// or have checked in (Interaction 'going' or 'attended', see domain/eventMessage.js).
const xatEsdevenimentSchema = new Schema(
  {
    eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true, unique: true },
  },
  { timestamps: true },
);

export default mongoose.model('XatEsdeveniment', xatEsdevenimentSchema, 'xatsEsdeveniment');
