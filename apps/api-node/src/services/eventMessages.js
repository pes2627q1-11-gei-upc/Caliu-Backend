import MissatgeEsdeveniment from '../models/MissatgeEsdeveniment.js';
import User from '../models/User.js';
import XatEsdeveniment from '../models/XatEsdeveniment.js';

// Event room. The daily task (#252) creates those of non-ended events, but an event
// may arrive after the last run: if it has none, it is created now. The unique index on eventId avoids duplicating it
// when two requests create it at once; the one that loses the race (E11000) reads the existing one.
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

// Public profile of the sender shown with the message; never the email (RNF-12).
export function senderProfile(user) {
  return { id: String(user._id), username: user.username ?? null, avatarUrl: user.avatarUrl ?? null };
}

// API and WebSocket format: { id, eventId, sender: { id, username, avatarUrl }, text, createdAt, deletedAt }.
// A deleted message (#266) keeps its place in the history, without the text: the app shows «Missatge eliminat».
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

// Saves an already validated message and returns it in the API format.
export async function saveEventMessage(eventId, sender, text) {
  const chat = await ensureEventChat(eventId);
  const saved = await MissatgeEsdeveniment.create({ xatId: chat._id, senderId: sender.id, text });
  return toApiMessage(saved, eventId, sender);
}

/**
 * Room history (#257): the `limit` messages before `before` (or the most recent ones if there is none),
 * in chronological order (oldest to newest). `nextCursor` is the id of the oldest one in the page to request
 * the earlier ones, or null if there are no more. Returns null if `before` is not a message of this room.
 */
export async function listEventMessages(eventId, { limit, before }) {
  const chat = await XatEsdeveniment.findOne({ eventId }).select('_id').lean();
  if (!chat) return before ? null : { items: [], nextCursor: null };
  const filter = { xatId: chat._id };
  if (before) {
    const cursor = await MissatgeEsdeveniment.findOne({ _id: before, xatId: chat._id }).select('createdAt').lean();
    if (!cursor) return null;
    // Stable order even if two messages have the same time: (createdAt, _id), like the index.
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
 * Soft delete of an own message (#266, HU 65). Returns { status: 'not_found' } if it is not a message of the
 * event's room, { status: 'not_owner' } if another person wrote it and { status: 'deleted' } if it is now
 * deleted. It is idempotent and keeps the time of the first deletion: `deletedAt` (Date) is only present when
 * this call deleted it, to broadcast it only once (#267). The text is removed from the database.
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
