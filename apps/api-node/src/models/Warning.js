import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  recipient: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  sender: mongoose.Schema.Types.ObjectId,
  text: { type: String, required: true, maxlength: 1000 },
  readAt: Date,
}, { timestamps: true });

export default mongoose.model('Warning', schema, 'avisos');
