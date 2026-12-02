import mongoose from 'mongoose';

const { Schema } = mongoose;

// Sala de xat d'un esdeveniment (#252, HU 63). Una per esdeveniment: l'índex únic d'`eventId` ho garanteix
// també si dues instàncies de l'API la creen alhora. Els membres no es desen aquí: són els assistents de
// l'esdeveniment (Interaction 'attended', vegeu sockets/chatRooms.js).
const xatEsdevenimentSchema = new Schema(
  {
    eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true, unique: true },
  },
  { timestamps: true },
);

export default mongoose.model('XatEsdeveniment', xatEsdevenimentSchema, 'xatsEsdeveniment');
