import mongoose from 'mongoose';
import Warning from '../models/Warning.js';
import User from '../models/User.js';
import { withModerationLog } from '../services/moderationLog.js';
import { invalid, validateFields } from '../domain/userValidation.js';

export async function createWarning(req, res, next) {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Cal ser administrador' });
    validateFields(req.body, ['text']);
    const text = req.body.text;
    if (typeof text !== 'string' || !text.trim() || text.trim().length > 1000) throw invalid('Text de l’avís no vàlid');
    const recipient = req.params.id;
    if (!mongoose.isObjectIdOrHexString(recipient) || !await User.exists({ _id: recipient })) return res.sendStatus(404);
    // Sending a warning is a moderation action: it is recorded in the log (#324), with the text as the reason.
    const warning = await withModerationLog(
      { action: 'warning', admin: req.user._id, user: recipient, reason: text.trim() },
      () => Warning.create({ recipient, sender: req.user._id, text: text.trim() }),
    );
    res.status(201).json({ id: warning._id });
  } catch (err) { next(err); }
}

export async function pendingWarnings(req, res, next) {
  try {
    const items = await Warning.find({ recipient: req.user._id, readAt: null }).select('text createdAt').sort({ createdAt: -1 }).lean();
    res.json({ items });
  } catch (err) { next(err); }
}

export async function readWarning(req, res, next) {
  try {
    const { id } = req.params;
    if (!mongoose.isObjectIdOrHexString(id)) return res.sendStatus(404);
    const result = await Warning.updateOne({ _id: id, recipient: req.user._id }, { $min: { readAt: new Date() } });
    res.sendStatus(result.matchedCount ? 204 : 404);
  } catch (err) { next(err); }
}
