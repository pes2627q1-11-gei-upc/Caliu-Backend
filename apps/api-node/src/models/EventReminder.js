import mongoose from 'mongoose';

const { Schema } = mongoose;

// Recordatori «Hi aniré» ja enviat (#271, HU 20). L'índex únic (usuari, esdeveniment) garanteix que cada persona
// el rebi com a molt un cop, encara que la tasca s'executi diverses vegades o en dues instàncies alhora. Es
// reserva abans d'enviar-lo. Els registres s'esborren sols al cap de 60 dies (TTL): l'esdeveniment ja ha passat.
const eventReminderSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
  sentAt: { type: Date, required: true },
});

eventReminderSchema.index({ userId: 1, eventId: 1 }, { unique: true });
eventReminderSchema.index({ sentAt: 1 }, { expireAfterSeconds: 60 * 24 * 60 * 60 });

export default mongoose.model('EventReminder', eventReminderSchema, 'recordatorisEnviats');
