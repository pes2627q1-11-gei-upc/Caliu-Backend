import mongoose from 'mongoose';

export const SESSION_TITLE_LENGTH = 80;

const sessioXatbotSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'User', index: true },
    // History (#163): beginning of the user's first message. No value while the session is empty.
    title: { type: String, trim: true, maxlength: SESSION_TITLE_LENGTH },
    // Last saved message (or session creation): sorts the history from most recent to oldest.
    lastActivityAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

sessioXatbotSchema.index({ userId: 1, lastActivityAt: -1, _id: -1 });

export default mongoose.model('SessioXatbot', sessioXatbotSchema, 'sessionsXatbot');
