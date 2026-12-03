import mongoose from 'mongoose';
import Interaction from '../models/Interaction.js';
import Event from '../models/Event.js';

export async function going(req, res, next) {
  try {
    const eventId = req.params.id;
    if (!mongoose.isObjectIdOrHexString(eventId) || !await Event.exists({ _id: eventId })) {
      return res.status(404).json({ error: 'Esdeveniment no trobat' });
    }
    if (req.method === 'PUT' && !await Event.exists({ _id: eventId, archivedAt: null, $or: [
      { endDate: { $gte: new Date() } }, { endDate: null, startDate: { $gte: new Date() } },
    ] })) return res.status(409).json({ error: 'L’esdeveniment ha acabat o està arxivat' });
    const key = { userId: req.user._id, eventId, type: 'going' };
    if (req.method === 'GET') return res.json({ going: Boolean(await Interaction.exists(key)) });
    if (req.method === 'DELETE') await Interaction.deleteOne(key);
    else {
      const now = new Date();
      try {
        await Interaction.updateOne(key, { $setOnInsert: { createdAt: now, updatedAt: now } }, { upsert: true, timestamps: false });
      } catch (err) {
        const index = err.keyPattern;
        if (err.code !== 11000 || index?.userId !== 1 || index.type !== 1 || index.eventId !== 1) throw err;
      }
    }
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
}
