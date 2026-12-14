import { accountWrite } from '../services/accountWrites.js';
import { WebSocket } from 'ws';
import { MAX_TEXT_LENGTH, cleanMessageText, isRoomMember, roomMemberIds } from '../domain/eventMessage.js';
import { saveEventMessage } from '../services/eventMessages.js';
import { notifyChatMessage } from '../services/chatNotifications.js';
import { RATE_LIMITED_MESSAGE, consumeEventMessageQuota } from '../middlewares/chatRateLimit.js';
import { logRealtimeError as logError } from './logRealtimeError.js';

// Difusió dels missatges nous i dels esborrats als membres connectats d'una sala (#263, #267, èpica #19).
//
// Sala = esdeveniment. Membres = qui ha marcat «Hi aniré» o hi ha fet check-in (#253, vegeu domain/eventMessage.js).
// La pertinença es consulta a MongoDB a cada missatge: qui desmarca «Hi aniré» deixa de rebre'n.
//
// Protocol (un cop autenticat, vegeu realtime.js):
//   client → servidor  {"type":"message","eventId":"<id>","text":"...","clientId":"<opcional>"}
//   servidor → membres {"type":"message","message":{id,eventId,sender:{id,username,avatarUrl},text,createdAt,deletedAt}}
//   servidor → emissor {"type":"message_ack","clientId","messageId"}   (només si ha enviat clientId)
//   servidor → emissor {"type":"error","code","error","clientId"?}     (el socket continua obert)
//   servidor → membres {"type":"message_deleted","eventId","messageId","deletedAt"}   (l'autor l'ha esborrat
//                      amb DELETE /events/{id}/messages/{messageId}, #267: l'app el mostra com a «Missatge eliminat»)
// Cada missatge es desa a MongoDB (MissatgeEsdeveniment, #256) abans de difondre'l. També es poden enviar
// per REST (POST /events/{id}/messages), que fa servir `broadcastToRoom` per difondre'ls.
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

// clientId és opcional i només serveix perquè el client relacioni la confirmació o l'error amb el seu enviament.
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
 * Gestió de sales sobre el registre de connexions de realtime.js.
 * `broadcastToRoom` envia `payload` a tots els sockets oberts dels membres de la sala i retorna quants n'ha enviat.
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
    // El mateix límit que POST /events/{id}/messages, amb el mateix comptador.
    if (!await consumeEventMessageQuota(ws.userId)) throw new ChatError('RATE_LIMITED');
    if (!await isRoomMember(ws.userId, eventId)) throw new ChatError('NOT_A_MEMBER');
    const chatMessage = await saveEventMessage(eventId, ws.profile, text);
    await broadcastToRoom(eventId, { type: 'message', message: chatMessage });
    // Avís push als altres membres (#401). No s'espera: no llança mai i no ha de retardar la confirmació.
    notifyChatMessage(eventId, chatMessage);
    return chatMessage;
  }

  async function handle(ws, data, isBinary) {
    let clientId;
    try {
      const message = parseClientMessage(data, isBinary);
      clientId = readClientId(message);
      if (message.type === 'auth') return; // un reintent d'auth del client ja autenticat no és un error
      if (message.type !== 'message') throw new ChatError('UNKNOWN_TYPE');
      const published = await accountWrite([ws.userId], () => publishMessage(ws, message));
      if (clientId) send(ws, { type: 'message_ack', clientId, messageId: published.id });
    } catch (err) {
      const code = err instanceof ChatError ? err.chatCode : 'INTERNAL_ERROR';
      if (code === 'INTERNAL_ERROR') logError('error en difondre un missatge', err);
      send(ws, { type: 'error', code, error: CHAT_ERRORS[code], ...(clientId ? { clientId } : {}) });
    }
  }

  // Els missatges d'un mateix socket es processen en ordre: la consulta de pertinença és asíncrona i,
  // sense la cua, un missatge posterior podria difondre's abans que l'anterior.
  function handleClientMessage(ws, data, isBinary) {
    ws.chatQueue = (ws.chatQueue ?? Promise.resolve()).then(() => handle(ws, data, isBinary));
    return ws.chatQueue;
  }

  return { broadcastToRoom, handleClientMessage };
}
