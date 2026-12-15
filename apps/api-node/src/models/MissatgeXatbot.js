import mongoose from 'mongoose';

const missatgeXatbotSchema = new mongoose.Schema(
  {
    sessionId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'SessioXatbot' },
    role: { type: String, required: true, enum: ['user', 'assistant'] },
    content: { type: String, required: true, trim: true, maxlength: 10000 },
    // Only in assistant answers (#390), so the history shows them like the POST. Old
    // messages do not have it: they are returned as text without events or filters (see domain/chatHistory.js).
    type: { type: String, enum: ['text', 'plan'] },
    eventIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Event' }], default: undefined },
    filters: { type: mongoose.Schema.Types.Mixed },
    plan: { type: mongoose.Schema.Types.Mixed },
  },
  { timestamps: true },
);

missatgeXatbotSchema.index({ sessionId: 1, createdAt: 1 });

export default mongoose.model('MissatgeXatbot', missatgeXatbotSchema, 'missatgesXatbot');
