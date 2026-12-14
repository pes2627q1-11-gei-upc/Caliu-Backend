import mongoose from 'mongoose';
import { REMINDER_KINDS } from '../domain/eventReminder.js';

const { Schema } = mongoose;

// Recordatori «Hi aniré» ja enviat (#271, HU 20). L'índex únic (usuari, esdeveniment, tipus) garanteix que cada
// persona rebi cada tipus com a molt un cop, encara que la tasca s'executi diverses vegades o en dues instàncies alhora. Es
// reserva abans d'enviar-lo. Els registres s'esborren sols al cap de 60 dies (TTL): l'esdeveniment ja ha passat.
const eventReminderSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
  sentAt: { type: Date, required: true },
  // Tipus de recordatori (#404): el del mateix dia o el del dia abans. Els registres anteriors no en tenen i són del
  // mateix dia (vegeu config/eventReminderIndexes.js).
  kind: { type: String, enum: REMINDER_KINDS, required: true, default: 'same_day' },
});

// Un de cada tipus per persona i acte.
eventReminderSchema.index({ userId: 1, eventId: 1, kind: 1 }, { unique: true });
eventReminderSchema.index({ sentAt: 1 }, { expireAfterSeconds: 60 * 24 * 60 * 60 });

export default mongoose.model('EventReminder', eventReminderSchema, 'recordatorisEnviats');
