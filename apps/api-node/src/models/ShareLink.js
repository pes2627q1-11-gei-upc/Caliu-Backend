import mongoose from 'mongoose';
import { MAX_SHARE_EVENTS, SHARE_CODE_LENGTH } from '../domain/shareLink.js';

const { Schema } = mongoose;

// Enllaç compartit d'una llista d'esdeveniments (#341, HU 238). Només guarda el codi públic i els identificadors
// dels esdeveniments, en l'ordre triat: el títol, les dates i la resta es llegeixen de l'esdeveniment en consultar
// l'enllaç, de manera que un esdeveniment esborrat o passat es mostra com a tal.
// `createdBy` és intern (control d'abusos): no surt mai per l'endpoint públic (RNF-12). És opcional perquè una
// futura baixa del compte el pugui treure sense invalidar l'enllaç.
const shareLinkSchema = new Schema(
  {
    code: {
      type: String,
      required: true,
      match: new RegExp(`^[A-Za-z0-9_-]{${SHARE_CODE_LENGTH}}$`),
    },
    eventIds: {
      type: [{ type: Schema.Types.ObjectId, ref: 'Event' }],
      validate: {
        validator: (ids) => ids.length >= 1 && ids.length <= MAX_SHARE_EVENTS,
        message: `Un enllaç ha de tenir entre 1 i ${MAX_SHARE_EVENTS} esdeveniments`,
      },
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

// L'índex únic garanteix que dos enllaços no comparteixin codi: si el codi a l'atzar ja existeix, se'n genera
// un altre (vegeu services/shareLinks.js).
shareLinkSchema.index({ code: 1 }, { unique: true });

export default mongoose.model('ShareLink', shareLinkSchema, 'enllacosCompartits');
