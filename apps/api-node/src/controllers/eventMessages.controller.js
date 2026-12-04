import mongoose from 'mongoose';
import Event from '../models/Event.js';
import { httpError } from '../domain/httpError.js';
import { validateFields } from '../domain/userValidation.js';
import { cleanMessageText, isRoomMember } from '../domain/eventMessage.js';
import { saveEventMessage, senderProfile } from '../services/eventMessages.js';
import { CHAT_ERRORS } from '../sockets/chatRooms.js';

// POST /events/{id}/messages (#256, HU 64): envia un missatge de text al xat de l'esdeveniment.
// Només hi poden escriure els membres de la sala (vegeu domain/eventMessage.js). El missatge es desa i es
// difon als membres connectats pel WebSocket, amb el mateix format que els enviats per /ws.
export async function postEventMessage(req, res, next) {
  try {
    validateFields(req.body, ['text']);
    const text = cleanMessageText(req.body.text);
    if (text === null) throw httpError(400, CHAT_ERRORS.INVALID_TEXT, 'INVALID_TEXT');
    const eventId = req.params.id.toLowerCase();
    if (!mongoose.isObjectIdOrHexString(eventId) || !await Event.exists({ _id: eventId })) {
      throw httpError(404, 'Esdeveniment no trobat');
    }
    if (!await isRoomMember(req.user._id, eventId)) {
      throw httpError(403, CHAT_ERRORS.NOT_A_MEMBER, 'NOT_A_MEMBER');
    }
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
