import MissatgeEsdeveniment from '../models/MissatgeEsdeveniment.js';
import User from '../models/User.js';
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

// Format de l'API i del WebSocket: { id, eventId, sender: { id, username, avatarUrl }, text, createdAt, deletedAt }.
// D'un missatge esborrat (#266) es manté el lloc a l'historial, sense el text: l'app mostra «Missatge eliminat».
function toApiMessage(doc, eventId, sender) {
  const deletedAt = doc.deletedAt ? doc.deletedAt.toISOString() : null;
  return {
    id: String(doc._id),
    eventId: String(eventId),
    sender: { ...sender },
    text: deletedAt ? null : doc.text,
    createdAt: doc.createdAt.toISOString(),
    deletedAt,
  };
}

// Desa un missatge ja validat i el retorna amb el format de l'API.
export async function saveEventMessage(eventId, sender, text) {
  const chat = await ensureEventChat(eventId);
  const saved = await MissatgeEsdeveniment.create({ xatId: chat._id, senderId: sender.id, text });
  return toApiMessage(saved, eventId, sender);
}

/**
 * Historial de la sala (#257): els `limit` missatges anteriors a `before` (o els més recents si no n'hi ha),
 * en ordre cronològic (del més antic al més nou). `nextCursor` és l'id del més antic de la pàgina per demanar
 * els anteriors, o null si ja no n'hi ha. Retorna null si `before` no és un missatge d'aquesta sala.
 */
export async function listEventMessages(eventId, { limit, before }) {
  const chat = await XatEsdeveniment.findOne({ eventId }).select('_id').lean();
  if (!chat) return before ? null : { items: [], nextCursor: null };
  const filter = { xatId: chat._id };
  if (before) {
    const cursor = await MissatgeEsdeveniment.findOne({ _id: before, xatId: chat._id }).select('createdAt').lean();
    if (!cursor) return null;
    // Ordre estable encara que dos missatges tinguin la mateixa hora: (createdAt, _id), com l'índex.
    filter.$or = [
      { createdAt: { $lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, _id: { $lt: cursor._id } },
    ];
  }
  const page = await MissatgeEsdeveniment.find(filter)
    .sort({ createdAt: -1, _id: -1 }).limit(limit + 1).select('senderId text createdAt deletedAt').lean();
  const hasMore = page.length > limit;
  const messages = page.slice(0, limit).reverse();
  // Detached messages share a placeholder sender in the API, never a profile lookup.
  const senderIds = [...new Set(messages.filter((doc) => doc.senderId).map(({ senderId }) => String(senderId)))];
  const users = await User.find({ _id: { $in: senderIds } }).select('username avatarUrl').lean();
  const profiles = new Map(users.map((user) => [String(user._id), senderProfile(user)]));
  const items = messages.map((doc) => toApiMessage(doc, eventId,
    profiles.get(String(doc.senderId)) ?? senderProfile({ _id: doc.senderId ?? '000000000000000000000000' })));
  return { items, nextCursor: hasMore ? items[0].id : null };
}

/**
 * Esborrat lògic d'un missatge propi (#266, HU 65). Retorna { status: 'not_found' } si no és un missatge de la
 * sala de l'esdeveniment, { status: 'not_owner' } si l'ha escrit una altra persona i { status: 'deleted' } si ara
 * està esborrat. És idempotent i conserva l'hora del primer esborrat: `deletedAt` (Date) només hi és quan l'ha
 * esborrat aquesta crida, per difondre-ho un sol cop (#267). El text s'elimina de la base de dades.
 */
export async function deleteOwnMessage(eventId, messageId, userId) {
  const chat = await XatEsdeveniment.findOne({ eventId }).select('_id').lean();
  if (!chat) return { status: 'not_found' };
  const message = await MissatgeEsdeveniment.findOne({ _id: messageId, xatId: chat._id }).select('senderId').lean();
  if (!message) return { status: 'not_found' };
  if (String(message.senderId) !== String(userId)) return { status: 'not_owner' };
  const deletedAt = new Date();
  const { modifiedCount } = await MissatgeEsdeveniment.updateOne(
    { _id: message._id, deletedAt: null },
    { $set: { deletedAt }, $unset: { text: 1 } },
  );
  return { status: 'deleted', ...(modifiedCount ? { deletedAt } : {}) };
}
