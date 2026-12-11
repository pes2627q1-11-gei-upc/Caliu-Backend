import Event from '../models/Event.js';
import ShareLink from '../models/ShareLink.js';
import { httpError } from '../domain/httpError.js';
import { PUBLIC_EVENT_FIELDS, generateShareCode, isShareCode, publicShareEvent } from '../domain/shareLink.js';

// Intents de generar un codi lliure. Amb ~60 bits d'atzar, una col·lisió ja és molt improbable.
export const MAX_CODE_ATTEMPTS = 5;

const isCodeCollision = (err) => err.code === 11000 && Object.hasOwn(err.keyPattern ?? err.keyValue ?? {}, 'code');

// Crea l'enllaç amb els esdeveniments que existeixen, en l'ordre demanat; els que no existeixen es descarten.
// Retorna null si no n'existeix cap. Si el codi a l'atzar ja és d'un altre enllaç, en prova un altre.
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

// Consulta pública d'un enllaç (#342). Retorna null si el codi no existeix. Només es llegeixen el codi, la data i
// els esdeveniments: `createdBy` no surt mai de la base de dades per aquí (RNF-12). Els esdeveniments van en
// l'ordre de l'enllaç; un d'esborrat queda com a `missing`.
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
