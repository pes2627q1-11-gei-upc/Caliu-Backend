import Interaction from '../models/Interaction.js';
import Event from '../models/Event.js';
import { invalid } from '../domain/userValidation.js';
import { localToUtc } from '../domain/localTime.js';
import { eventLanguage } from '../domain/eventLanguage.js';
import { localizeEvent } from '../domain/eventTranslation.js';

function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw invalid('Cal una data YYYY-MM-DD');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || !date.toISOString().startsWith(value)) throw invalid('Data no vàlida');
  // Mitjanit d'aquell dia a Barcelona: la ingesta hi desa els actes de dia sencer (vegeu domain/localTime.js).
  return localToUtc(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

// Només els camps públics del calendari; no s'exposen traduccions ni metadades internes.
function toCalendarItem(doc, language) {
  const { _id, title, startDate, endDate, images } = localizeEvent(doc, language);
  return { _id, title, startDate, endDate, images: images ?? [] };
}

// Dies [from, to) en hora de Barcelona, inclou actes iniciats abans del primer dia.
export async function calendar(req, res, next) {
  try {
    const language = eventLanguage(req, res);
    const from = day(req.query.from);
    const to = day(req.query.to);
    if (to <= from) throw invalid('to ha de ser posterior a from');
    const ids = await Interaction.distinct('eventId', { userId: req.user._id, type: { $in: ['favorite', 'going'] } });
    const items = await Event.find({ _id: { $in: ids }, startDate: { $lt: to },
      $expr: { $gte: [{ $ifNull: ['$endDate', '$startDate'] }, from] },
    }).select('title startDate endDate images translations sourceLanguage sourceHash').sort({ startDate: 1, _id: 1 }).lean();
    res.json({ items: items.map((doc) => toCalendarItem(doc, language)) });
  } catch (err) {
    next(err);
  }
}
