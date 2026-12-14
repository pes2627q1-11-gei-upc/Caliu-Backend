import mongoose from 'mongoose';
import Event from '../models/Event.js';
import { httpError } from '../domain/httpError.js';
import { validateFields } from '../domain/userValidation.js';
import { cleanMessageText, isRoomMember, parseMessagePage, roomMemberIds } from '../domain/eventMessage.js';
import { deleteOwnMessage, ensureEventChat, listEventMessages, saveEventMessage, senderProfile } from '../services/eventMessages.js';
import { notifyChatMessage } from '../services/chatNotifications.js';
import { CHAT_ERRORS } from '../sockets/chatRooms.js';

// Comprovació comuna d'accés a la sala: 404 si l'esdeveniment no existeix, 403 si l'usuari no n'és membre
// (vegeu domain/eventMessage.js). Retorna l'identificador de l'esdeveniment en minúscules.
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

// Difon pel WebSocket als membres connectats de la sala. El canvi ja està desat: si la difusió falla, es registra
// i la petició respon igualment amb èxit (els clients el veuran en tornar a carregar l'historial).
async function broadcast(req, eventId, payload) {
  try {
    await req.app.locals.realtime?.broadcastToRoom(eventId, payload);
  } catch {
    console.error('No s’ha pogut difondre un canvi del xat');
  }
}

// GET /events/{id}/chat (#253, HU 63): accés a la sala de xat de l'esdeveniment, només per a qui ha marcat
// «Hi aniré» (o hi ha fet check-in). Si l'esdeveniment encara no en té, es crea ara.
export async function getEventChat(req, res, next) {
  try {
    const eventId = await requireRoomMember(req);
    const [chat, memberIds] = await Promise.all([ensureEventChat(eventId), roomMemberIds(eventId)]);
    res.json({ id: String(chat._id), eventId, memberCount: memberIds.length });
  } catch (err) {
    next(err);
  }
}

// GET /events/{id}/messages (#257, HU 64): historial de la sala per pàgines, en ordre cronològic (del més
// antic al més nou). Sense `before`, retorna els més recents; amb `before=<nextCursor>`, els anteriors.
// Només per als membres de la sala, igual que per escriure-hi.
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

// POST /events/{id}/messages (#256, HU 64): envia un missatge de text al xat de l'esdeveniment.
// Només hi poden escriure els membres de la sala. El missatge es desa i es difon als membres connectats pel
// WebSocket, amb el mateix format que els enviats per /ws. Els altres membres en reben un avís push (#401).
export async function postEventMessage(req, res, next) {
  try {
    validateFields(req.body, ['text']);
    const text = cleanMessageText(req.body.text);
    if (text === null) throw httpError(400, CHAT_ERRORS.INVALID_TEXT, 'INVALID_TEXT');
    const eventId = await requireRoomMember(req);
    const message = await saveEventMessage(eventId, senderProfile(req.user), text);
    await broadcast(req, message.eventId, { type: 'message', message });
    // No s'espera: no llança mai i l'enviament a FCM no ha de retardar la resposta.
    notifyChatMessage(message.eventId, message);
    res.status(201).json(message);
  } catch (err) {
    next(err);
  }
}

// DELETE /events/{id}/messages/{messageId} (#266, HU 65): esborrat lògic d'un missatge propi. Només l'autor el
// pot esborrar, encara que ja no sigui membre de la sala (així pot retirar el que hi ha escrit). Respon 204,
// també si ja estava esborrat. El primer esborrat es difon als membres connectats com a `message_deleted` (#267).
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
