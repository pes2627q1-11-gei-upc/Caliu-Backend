import Event from '../models/Event.js';
import ShareLink from '../models/ShareLink.js';
import { httpError } from '../domain/httpError.js';
import { PUBLIC_EVENT_FIELDS, generateShareCode, isShareCode, publicShareEvent } from '../domain/shareLink.js';

// Attempts to generate a free code. With ~60 random bits, a collision is already very unlikely.
export const MAX_CODE_ATTEMPTS = 5;

const isCodeCollision = (err) => err.code === 11000 && Object.hasOwn(err.keyPattern ?? err.keyValue ?? {}, 'code');

// Creates the link with the events that exist, in the requested order; those that do not exist are discarded.
// Returns null if none exists. If the random code already belongs to another link, it tries another one.
export async function createShareLink(eventIds, createdBy, newCode = generateShareCode) {
  const found = new Set((await Event.distinct('_id', { _id: { $in: eventIds } })).map(String));
  const existing = eventIds.filter((id) => found.has(id));
  if (existing.length === 0) return null;

  for (let attempt = 1; attempt <= MAX_CODE_ATTEMPTS; attempt += 1) {
    try {
      return await ShareLink.create({ code: newCode(), eventIds: existing, createdBy });
    } catch (err) {
      if (!isCodeCollision(err)) throw err;
    }
  }
  throw httpError(503, "No s'ha pogut generar l'enllaç; torna-ho a provar", 'SHARE_CODE_UNAVAILABLE');
}

// Public query of a link (#342). Returns null if the code does not exist. Only the code, the date and
// the events are read: `createdBy` never leaves the database through here (RNF-12). The events go in
// the link's order; a deleted one is left as `missing`.
export async function findPublicShareLink(code, { now = new Date(), language = null } = {}) {
  if (!isShareCode(code)) return null;
  const link = await ShareLink.findOne({ code }).select('code eventIds createdAt').lean();
  if (!link) return null;
  const events = await Event.find({ _id: { $in: link.eventIds } }).select(PUBLIC_EVENT_FIELDS).lean();
  const byId = new Map(events.map((event) => [String(event._id), event]));
  return {
    code: link.code,
    createdAt: link.createdAt,
    events: link.eventIds.map(String).map((id) => publicShareEvent(id, byId.get(id), { now, language })),
  };
}
