import mongoose from 'mongoose';

const { Schema } = mongoose;

// Sala de xat d'un esdeveniment (#252, HU 63). Una per esdeveniment: l'índex únic d'`eventId` ho garanteix
// també si dues instàncies de l'API la creen alhora. Els membres no es desen aquí: són qui ha marcat «Hi aniré»
// o hi ha fet check-in (Interaction 'going' o 'attended', vegeu domain/eventMessage.js).
const xatEsdevenimentSchema = new Schema(
  {
    eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true, unique: true },
  },
  { timestamps: true },
);

export default mongoose.model('XatEsdeveniment', xatEsdevenimentSchema, 'xatsEsdeveniment');
