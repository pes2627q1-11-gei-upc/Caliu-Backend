import mongoose from 'mongoose';
import { cleanMessageText } from '../domain/eventMessage.js';

const { Schema } = mongoose;

// Missatge de text del xat d'un esdeveniment (#256, HU 64). Pertany a la sala (XatEsdeveniment) i guarda
// només l'identificador de l'emissor: el perfil públic (username, avatar) es llegeix de User en mostrar-lo.
const missatgeEsdevenimentSchema = new Schema(
  {
    xatId: { type: Schema.Types.ObjectId, ref: 'XatEsdeveniment', required: true },
    senderId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    text: {
      type: String,
      required: true,
      validate: { validator: (value) => cleanMessageText(value) === value, message: 'Text del missatge no vàlid' },
    },
  },
  { timestamps: true },
);

// Historial d'una sala del més recent al més antic, amb _id per desempatar (paginació, #257).
missatgeEsdevenimentSchema.index({ xatId: 1, createdAt: -1, _id: -1 });

export default mongoose.model('MissatgeEsdeveniment', missatgeEsdevenimentSchema, 'missatgesEsdeveniment');
