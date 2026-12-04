import mongoose from 'mongoose';
import Event from '../models/Event.js';
import { httpError } from '../domain/httpError.js';
import { validateFields } from '../domain/userValidation.js';
import { cleanMessageText, isRoomMember, roomMemberIds } from '../domain/eventMessage.js';
import { ensureEventChat, saveEventMessage, senderProfile } from '../services/eventMessages.js';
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

// POST /events/{id}/messages (#256, HU 64): envia un missatge de text al xat de l'esdeveniment.
// Només hi poden escriure els membres de la sala. El missatge es desa i es difon als membres connectats pel
// WebSocket, amb el mateix format que els enviats per /ws.
export async function postEventMessage(req, res, next) {
  try {
    validateFields(req.body, ['text']);
    const text = cleanMessageText(req.body.text);
    if (text === null) throw httpError(400, CHAT_ERRORS.INVALID_TEXT, 'INVALID_TEXT');
    const eventId = await requireRoomMember(req);
    const message = await saveEventMessage(eventId, senderProfile(req.user), text);
    // El missatge ja està desat: si la difusió falla, l'emissor rep igualment el 201.
    try {
      await req.app.locals.realtime?.broadcastToRoom(message.eventId, { type: 'message', message });
    } catch {
      console.error('No s’ha pogut difondre un missatge del xat');
    }
    res.status(201).json(message);
  } catch (err) {
    next(err);
  }
}
