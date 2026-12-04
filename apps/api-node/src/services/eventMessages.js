import MissatgeEsdeveniment from '../models/MissatgeEsdeveniment.js';
import XatEsdeveniment from '../models/XatEsdeveniment.js';

// Sala de l'esdeveniment. La tasca diària (#252) crea les dels esdeveniments no acabats, però un esdeveniment
// pot arribar després de l'última execució: si no en té, es crea ara. L'índex únic d'eventId evita duplicar-la
// quan dues peticions la creen alhora; la que perd la cursa (E11000) llegeix la que ja existeix.
export async function ensureEventChat(eventId) {
  const existing = await XatEsdeveniment.findOne({ eventId }).select('_id').lean();
  if (existing) return existing;
  try {
    return await XatEsdeveniment.findOneAndUpdate(
      { eventId },
      { $setOnInsert: { eventId } },
      { upsert: true, new: true, lean: true, projection: { _id: 1 } },
    );
  } catch (err) {
    if (err?.code !== 11000) throw err;
    return XatEsdeveniment.findOne({ eventId }).select('_id').lean();
  }
}

// Perfil públic de l'emissor que es mostra amb el missatge; mai el correu (RNF-12).
export function senderProfile(user) {
  return { id: String(user._id), username: user.username ?? null, avatarUrl: user.avatarUrl ?? null };
}

/**
 * Desa un missatge ja validat i el retorna amb el format de l'API i del WebSocket:
 * { id, eventId, sender: { id, username, avatarUrl }, text, createdAt }.
 */
export async function saveEventMessage(eventId, sender, text) {
  const chat = await ensureEventChat(eventId);
  const saved = await MissatgeEsdeveniment.create({ xatId: chat._id, senderId: sender.id, text });
  return {
    id: String(saved._id),
    eventId: String(eventId),
    sender: { ...sender },
    text: saved.text,
    createdAt: saved.createdAt.toISOString(),
  };
}
