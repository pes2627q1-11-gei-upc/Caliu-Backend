import mongoose from 'mongoose';
import Interaction from '../models/Interaction.js';
import Event from '../models/Event.js';

export async function going(req, res, next) {
  try {
    const eventId = req.params.id;
    if (!mongoose.isObjectIdOrHexString(eventId) || !await Event.exists({ _id: eventId })) {
      return res.status(404).json({ error: 'Esdeveniment no trobat' });
    }
    const key = { userId: req.user._id, eventId, type: 'going' };
    if (req.method === 'GET') return res.json({ going: Boolean(await Interaction.exists(key)) });
    if (req.method === 'DELETE') await Interaction.deleteOne(key);
    else await Interaction.updateOne(key, { $setOnInsert: key }, { upsert: true });
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
}
