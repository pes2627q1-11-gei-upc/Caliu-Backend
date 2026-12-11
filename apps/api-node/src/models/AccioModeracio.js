import mongoose from 'mongoose';

const { Schema } = mongoose;

// Registre d'accions de moderació (#324, HU #235): qui (admin), a qui (user), quan (at) i per què (reason).
// Només s'hi afegeixen documents: cap endpoint els modifica ni els esborra. En un avís (#323), el motiu és el text.
export const MODERATION_ACTIONS = Object.freeze(['block', 'unblock', 'warning']);
// El més llarg que pot ser un motiu: el text d'un avís (1000). El motiu d'un bloqueig n'admet 500.
const MAX_LOGGED_REASON_LENGTH = 1000;

const accioModeracioSchema = new Schema({
  action: { type: String, enum: MODERATION_ACTIONS, required: true },
  admin: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  reason: { type: String, required: true, trim: true, minlength: 1, maxlength: MAX_LOGGED_REASON_LENGTH },
  at: { type: Date, required: true },
});

// Historial d'un usuari i llistat general, sempre del més recent al més antic.
accioModeracioSchema.index({ user: 1, at: -1, _id: -1 });
accioModeracioSchema.index({ at: -1, _id: -1 });

export default mongoose.model('AccioModeracio', accioModeracioSchema, 'accionsModeracio');
