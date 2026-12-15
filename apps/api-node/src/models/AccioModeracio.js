import mongoose from 'mongoose';

const { Schema } = mongoose;

// Account deletion redacts participant references and free text without removing the action.
export const MODERATION_ACTIONS = Object.freeze(['block', 'unblock', 'warning']);
// The longest a reason can be: the text of a warning (1000). A block reason allows 500.
const MAX_LOGGED_REASON_LENGTH = 1000;

const accioModeracioSchema = new Schema({
  action: { type: String, enum: MODERATION_ACTIONS, required: true },
  admin: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  reason: { type: String, required: true, trim: true, minlength: 1, maxlength: MAX_LOGGED_REASON_LENGTH },
  at: { type: Date, required: true },
});

// A user's history and the general list, always from most recent to oldest.
accioModeracioSchema.index({ user: 1, at: -1, _id: -1 });
accioModeracioSchema.index({ at: -1, _id: -1 });

export default mongoose.model('AccioModeracio', accioModeracioSchema, 'accionsModeracio');
