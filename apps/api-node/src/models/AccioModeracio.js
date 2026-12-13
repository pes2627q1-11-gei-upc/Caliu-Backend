import mongoose from 'mongoose';

const { Schema } = mongoose;

// Account deletion redacts participant references and free text without removing the action.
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
