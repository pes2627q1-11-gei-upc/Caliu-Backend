import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  recipient: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  sender: { type: mongoose.Schema.Types.ObjectId, required: true },
  text: { type: String, required: true, maxlength: 1000 },
  readAt: Date,
}, { timestamps: true });

export default mongoose.model('Warning', schema, 'avisos');
