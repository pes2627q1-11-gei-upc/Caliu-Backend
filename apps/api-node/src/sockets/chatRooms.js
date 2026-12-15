import { accountWrite } from '../services/accountWrites.js';
import { WebSocket } from 'ws';
import { MAX_TEXT_LENGTH, cleanMessageText, isRoomMember, roomMemberIds } from '../domain/eventMessage.js';
import { saveEventMessage } from '../services/eventMessages.js';
import { queueChatNotification } from '../services/chatNotifications.js';
import { RATE_LIMITED_MESSAGE, consumeEventMessageQuota } from '../middlewares/chatRateLimit.js';
import { logRealtimeError as logError } from './logRealtimeError.js';

// Broadcast of new and deleted messages to the connected members of a room (#263, #267, epic #19).
//
// Room = event. Members = those who have marked «Hi aniré» or have checked in (#253, see domain/eventMessage.js).
// Membership is checked in MongoDB on every message: whoever unmarks «Hi aniré» stops receiving them.
//
// Protocol (once authenticated, see realtime.js):
//   client → server    {"type":"message","eventId":"<id>","text":"...","clientId":"<optional>"}
//   server → members   {"type":"message","message":{id,eventId,sender:{id,username,avatarUrl},text,createdAt,deletedAt}}
//   server → sender    {"type":"message_ack","clientId","messageId"}   (only if it sent clientId)
//   server → sender    {"type":"error","code","error","clientId"?}     (the socket stays open)
//   server → members   {"type":"message_deleted","eventId","messageId","deletedAt"}   (the author deleted it
//                      with DELETE /events/{id}/messages/{messageId}, #267: the app shows it as «Missatge eliminat»)
// Each message is saved to MongoDB (MissatgeEsdeveniment, #256) before broadcasting it. They can also be sent
// via REST (POST /events/{id}/messages), which uses `broadcastToRoom` to broadcast them.
export { MAX_TEXT_LENGTH, isRoomMember };
const MAX_CLIENT_ID_LENGTH = 64;

export const CHAT_ERRORS = Object.freeze({
  INVALID_MESSAGE: 'Missatge no vàlid',
  UNKNOWN_TYPE: 'Tipus de missatge desconegut',
  INVALID_EVENT: 'Identificador d’esdeveniment no vàlid',
  INVALID_TEXT: `El text ha de tenir entre 1 i ${MAX_TEXT_LENGTH} caràcters, sense caràcters de control`,
  NOT_A_MEMBER: 'Només qui ha marcat «Hi aniré» pot accedir al xat de l’esdeveniment',
  RATE_LIMITED: RATE_LIMITED_MESSAGE,
  INTERNAL_ERROR: 'Error intern del servidor',
});

class ChatError extends Error {
  constructor(code) {
    super(CHAT_ERRORS[code]);
    this.chatCode = code;
  }
}

function send(ws, payload) {
  if (ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(payload), (err) => { if (err) logError('error en enviar', err); });
  return true;
}

function parseClientMessage(data, isBinary) {
  if (isBinary) throw new ChatError('INVALID_MESSAGE');
  let message;
  try {
    message = JSON.parse(data.toString('utf8'));
  } catch {
    throw new ChatError('INVALID_MESSAGE');
  }
  if (!message || typeof message !== 'object' || Array.isArray(message)) throw new ChatError('INVALID_MESSAGE');
  return message;
}

// clientId is optional and only lets the client match the ack or the error with its send.
function readClientId(message) {
  const { clientId } = message;
  return typeof clientId === 'string' && clientId.length > 0 && clientId.length <= MAX_CLIENT_ID_LENGTH
    ? clientId : undefined;
}

function validateChatMessage(message) {
  const { eventId, text } = message;
  if (typeof eventId !== 'string' || !/^[a-f0-9]{24}$/i.test(eventId)) throw new ChatError('INVALID_EVENT');
  const clean = cleanMessageText(text);
  if (clean === null) throw new ChatError('INVALID_TEXT');
  return { eventId: eventId.toLowerCase(), text: clean };
}

/**
 * Room management over the connection registry of realtime.js.
 * `broadcastToRoom` sends `payload` to all open sockets of the room members and returns how many it sent.
 */
export function createChatRooms(registry) {
  async function broadcastToRoom(eventId, payload) {
    const memberIds = await roomMemberIds(eventId);
    let delivered = 0;
    for (const memberId of memberIds) {
      for (const ws of registry.getSockets(String(memberId))) {
        if (send(ws, payload)) delivered += 1;
      }
    }
    return delivered;
  }

  async function publishMessage(ws, message) {
    const { eventId, text } = validateChatMessage(message);
    // The same limit as POST /events/{id}/messages, with the same counter.
    if (!await consumeEventMessageQuota(ws.userId)) throw new ChatError('RATE_LIMITED');
    if (!await isRoomMember(ws.userId, eventId)) throw new ChatError('NOT_A_MEMBER');
    const chatMessage = await saveEventMessage(eventId, ws.profile, text);
    await broadcastToRoom(eventId, { type: 'message', message: chatMessage });
    // Push notification to the other members (#401), without delaying the ack.
    queueChatNotification(eventId, chatMessage);
    return chatMessage;
  }

  async function handle(ws, data, isBinary) {
    let clientId;
    try {
      const message = parseClientMessage(data, isBinary);
      clientId = readClientId(message);
      if (message.type === 'auth') return; // an auth retry from an already authenticated client is not an error
      if (message.type !== 'message') throw new ChatError('UNKNOWN_TYPE');
      const published = await accountWrite([ws.userId], () => publishMessage(ws, message));
      if (clientId) send(ws, { type: 'message_ack', clientId, messageId: published.id });
    } catch (err) {
      const code = err instanceof ChatError ? err.chatCode : 'INTERNAL_ERROR';
      if (code === 'INTERNAL_ERROR') logError('error en difondre un missatge', err);
      send(ws, { type: 'error', code, error: CHAT_ERRORS[code], ...(clientId ? { clientId } : {}) });
    }
  }

  // Messages from the same socket are processed in order: the membership query is asynchronous and,
  // without the queue, a later message could be broadcast before the previous one.
  function handleClientMessage(ws, data, isBinary) {
    ws.chatQueue = (ws.chatQueue ?? Promise.resolve()).then(() => handle(ws, data, isBinary));
    return ws.chatQueue;
  }

  return { broadcastToRoom, handleClientMessage };
}
