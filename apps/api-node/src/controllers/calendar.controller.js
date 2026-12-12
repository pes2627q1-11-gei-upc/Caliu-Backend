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
function toCalendarItem(doc, language, sources) {
  const { _id, title, startDate, endDate, images } = localizeEvent(doc, language);
  return { _id, title, startDate, endDate, images: images ?? [], sources };
}

// Dies [from, to) en hora de Barcelona, inclou actes iniciats abans del primer dia.
export async function calendar(req, res, next) {
  try {
    const language = eventLanguage(req, res);
    const from = day(req.query.from);
    const to = day(req.query.to);
    if (to <= from) throw invalid('to ha de ser posterior a from');
    const interactions = await Interaction.find({ userId: req.user._id, type: { $in: ['favorite', 'going'] } })
      .select('eventId type').lean();
    const sourcesByEvent = new Map();
    for (const { eventId, type } of interactions) {
      const id = String(eventId);
      if (!sourcesByEvent.has(id)) sourcesByEvent.set(id, new Set());
      sourcesByEvent.get(id).add(type);
    }
    const ids = [...sourcesByEvent.keys()];
    const items = await Event.find({ _id: { $in: ids }, startDate: { $lt: to },
      $expr: { $gte: [{ $ifNull: ['$endDate', '$startDate'] }, from] },
    }).select('title startDate endDate images translations sourceLanguage sourceHash').sort({ startDate: 1, _id: 1 }).lean();
    res.json({ items: items.map((doc) => toCalendarItem(doc, language,
      ['favorite', 'going'].filter((type) => sourcesByEvent.get(String(doc._id)).has(type)))) });
  } catch (err) {
    next(err);
  }
}
