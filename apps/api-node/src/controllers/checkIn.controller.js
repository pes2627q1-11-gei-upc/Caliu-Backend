import mongoose from 'mongoose';
import Event from '../models/Event.js';
import Interaction from '../models/Interaction.js';
import { parseCheckInBody, verifyCheckIn } from '../domain/checkIn.js';

// Desa l'assistència verificada. Retorna { checkedInAt, created }; és idempotent.
async function recordAttendance(userId, eventId, now) {
  const attendance = { userId, eventId, type: 'attended' };
  try {
    const result = await Interaction.findOneAndUpdate(
      attendance,
      { $setOnInsert: { createdAt: now, updatedAt: now } },
      { upsert: true, new: true, timestamps: false, includeResultMetadata: true, lean: true },
    );
    return { checkedInAt: result.value.createdAt, created: !result.lastErrorObject?.updatedExisting };
  } catch (err) {
    // Dos check-ins simultanis: el segon xoca amb l'índex únic, però l'assistència ja existeix.
    const key = err.keyPattern;
    if (err.code !== 11000 || key?.userId !== 1 || key?.type !== 1 || key?.eventId !== 1) throw err;
    const existing = await Interaction.findOne(attendance).lean();
    return { checkedInAt: existing.createdAt, created: false };
  }
}

// POST /events/{id}/check-in (#244, HU #42): verifica amb la ubicació del dispositiu que l'usuari és a
// l'esdeveniment durant la seva franja horària i en desa l'assistència.
export async function checkIn(req, res, next) {
  try {
    const { id } = req.params;
    const position = parseCheckInBody(req.body);
    const event = mongoose.isValidObjectId(id) ? await Event.findById(id).lean() : null;
    if (!event) return res.status(404).json({ error: 'Esdeveniment no trobat' });

    const now = new Date();
    const distance = verifyCheckIn(event, position, now);
    const { checkedInAt, created } = await recordAttendance(req.user._id, event._id, now);
    return res.status(created ? 201 : 200).json({
      eventId: String(event._id),
      checkedInAt,
      distanceMeters: distance,
      alreadyCheckedIn: !created,
    });
  } catch (err) {
    return next(err);
  }
}
