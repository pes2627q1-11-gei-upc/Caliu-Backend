import Interaction from '../models/Interaction.js';
import Event from '../models/Event.js';
import { invalid } from '../domain/userValidation.js';

// La ingesta desa els actes de dia sencer de 00:00 a 23:59:59 en hora de Barcelona.
const localTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Madrid', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});

// Diferència en ms entre l'hora de Barcelona i UTC en aquest instant (+1 h o +2 h a l'estiu).
function zoneOffset(ms) {
  const part = Object.fromEntries(localTime.formatToParts(ms).map(({ type, value }) => [type, Number(value)]));
  const local = new Date(0);
  local.setUTCFullYear(part.year, part.month - 1, part.day);
  local.setUTCHours(part.hour, part.minute, part.second);
  return local.getTime() - ms;
}

function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw invalid('Cal una data YYYY-MM-DD');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || !date.toISOString().startsWith(value)) throw invalid('Data no vàlida');
  // Mitjanit d'aquell dia a Barcelona. La segona passada corregeix el desfasament si canvia entre els dos instants.
  const utcMidnight = date.getTime();
  return new Date(utcMidnight - zoneOffset(utcMidnight - zoneOffset(utcMidnight)));
}

// Dies [from, to) en hora de Barcelona, inclou actes iniciats abans del primer dia.
export async function calendar(req, res, next) {
  try {
    const from = day(req.query.from);
    const to = day(req.query.to);
    if (to <= from) throw invalid('to ha de ser posterior a from');
    const ids = await Interaction.distinct('eventId', { userId: req.user._id, type: { $in: ['favorite', 'going'] } });
    const items = await Event.find({ _id: { $in: ids }, startDate: { $lt: to },
      $expr: { $gte: [{ $ifNull: ['$endDate', '$startDate'] }, from] },
    }).select('title startDate endDate').sort({ startDate: 1, _id: 1 }).lean();
    res.json({ items });
  } catch (err) {
    next(err);
  }
}
