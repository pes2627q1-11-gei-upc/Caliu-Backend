import Event from '../models/Event.js';
import ShareLink from '../models/ShareLink.js';
import { httpError } from '../domain/httpError.js';
import { generateShareCode } from '../domain/shareLink.js';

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
