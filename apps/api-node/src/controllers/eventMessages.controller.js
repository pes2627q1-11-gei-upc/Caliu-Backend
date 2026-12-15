import mongoose from 'mongoose';
import Event from '../models/Event.js';
import { httpError } from '../domain/httpError.js';
import { validateFields } from '../domain/userValidation.js';
import { cleanMessageText, isRoomMember, parseMessagePage, roomMemberIds } from '../domain/eventMessage.js';
import { deleteOwnMessage, ensureEventChat, listEventMessages, saveEventMessage, senderProfile } from '../services/eventMessages.js';
import { queueChatNotification } from '../services/chatNotifications.js';
import { CHAT_ERRORS } from '../sockets/chatRooms.js';

// Common room access check: 404 if the event does not exist, 403 if the user is not a member
// (see domain/eventMessage.js). Returns the event identifier in lowercase.
async function requireRoomMember(req) {
  const eventId = req.params.id.toLowerCase();
  if (!mongoose.isObjectIdOrHexString(eventId) || !await Event.exists({ _id: eventId })) {
    throw httpError(404, 'Esdeveniment no trobat');
  }
  if (!await isRoomMember(req.user._id, eventId)) {
    throw httpError(403, CHAT_ERRORS.NOT_A_MEMBER, 'NOT_A_MEMBER');
  }
  return eventId;
}

// Broadcasts over the WebSocket to the connected room members. The change is already saved: if broadcasting fails, it
// is logged and the request still responds successfully (clients will see it when reloading the history).
async function broadcast(req, eventId, payload) {
  try {
    await req.app.locals.realtime?.broadcastToRoom(eventId, payload);
  } catch {
    console.error('No s’ha pogut difondre un canvi del xat');
  }
}

// GET /events/{id}/chat (#253, HU 63): access to the event chat room, only for those who have marked
// «Hi aniré» (or have checked in). If the event does not have one yet, it is created now.
export async function getEventChat(req, res, next) {
  try {
    const eventId = await requireRoomMember(req);
    const [chat, memberIds] = await Promise.all([ensureEventChat(eventId), roomMemberIds(eventId)]);
    res.json({ id: String(chat._id), eventId, memberCount: memberIds.length });
  } catch (err) {
    next(err);
  }
}

// GET /events/{id}/messages (#257, HU 64): paginated room history, in chronological order (from
// oldest to newest). Without `before`, returns the most recent ones; with `before=<nextCursor>`, the earlier ones.
// Only for room members, as for writing.
export async function listMessages(req, res, next) {
  try {
    const page = parseMessagePage(req.query);
    const eventId = await requireRoomMember(req);
    const result = await listEventMessages(eventId, page);
    if (!result) throw httpError(400, 'Paràmetre "before" no vàlid', 'INVALID_CURSOR');
    res.json(result);
  } catch (err) {
    next(err);
  }
}

// POST /events/{id}/messages (#256, HU 64): sends a text message to the event chat.
// Only room members can write. The message is saved and broadcast to connected members over the
// WebSocket, in the same format as those sent through /ws. The other members get a push notification (#401).
export async function postEventMessage(req, res, next) {
  try {
    validateFields(req.body, ['text']);
    const text = cleanMessageText(req.body.text);
    if (text === null) throw httpError(400, CHAT_ERRORS.INVALID_TEXT, 'INVALID_TEXT');
    const eventId = await requireRoomMember(req);
    const message = await saveEventMessage(eventId, senderProfile(req.user), text);
    await broadcast(req, message.eventId, { type: 'message', message });
    queueChatNotification(message.eventId, message);
    res.status(201).json(message);
  } catch (err) {
    next(err);
  }
}

// DELETE /events/{id}/messages/{messageId} (#266, HU 65): soft delete of an own message. Only the author can
// delete it, even if they are no longer a room member (so they can withdraw what they wrote). Responds 204,
// also if it was already deleted. The first deletion is broadcast to connected members as `message_deleted` (#267).
export async function deleteMessage(req, res, next) {
  try {
    const eventId = req.params.id.toLowerCase();
    const { messageId } = req.params;
    if (!mongoose.isObjectIdOrHexString(eventId) || !mongoose.isObjectIdOrHexString(messageId)
      || !await Event.exists({ _id: eventId })) {
      throw httpError(404, 'Missatge no trobat');
    }
    const id = messageId.toLowerCase();
    const { status, deletedAt } = await deleteOwnMessage(eventId, id, req.user._id);
    if (status === 'not_found') throw httpError(404, 'Missatge no trobat');
    if (status === 'not_owner') throw httpError(403, 'Només pots esborrar els teus missatges', 'NOT_MESSAGE_OWNER');
    if (deletedAt) {
      await broadcast(req, eventId, { type: 'message_deleted', eventId, messageId: id, deletedAt: deletedAt.toISOString() });
    }
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
}
