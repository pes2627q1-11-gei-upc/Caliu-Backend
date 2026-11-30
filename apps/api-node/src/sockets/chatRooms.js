import mongoose from 'mongoose';
import { WebSocket } from 'ws';
import Interaction from '../models/Interaction.js';

// Difusió dels missatges nous als membres connectats d'una sala (#263, èpica #19).
//
// Sala = esdeveniment. Membres = usuaris amb una Interaction 'attended' per a l'esdeveniment (els seus
// assistents). La pertinença es consulta a MongoDB a cada missatge: qui deixa d'assistir-hi deixa de rebre'n.
//
// Protocol (un cop autenticat, vegeu realtime.js):
//   client → servidor  {"type":"message","eventId":"<id>","text":"...","clientId":"<opcional>"}
//   servidor → membres {"type":"message","message":{id,eventId,sender:{id,username,avatarUrl},text,createdAt}}
//   servidor → emissor {"type":"message_ack","clientId","messageId"}   (només si ha enviat clientId)
//   servidor → emissor {"type":"error","code","error","clientId"?}     (el socket continua obert)
// La persistència dels missatges no forma part d'aquesta història: `broadcastToRoom` també és el punt
// d'entrada per a qui els desi.
export const MAX_TEXT_LENGTH = 1000;
const MAX_CLIENT_ID_LENGTH = 64;
// Controls Unicode prohibits, excepte els salts de línia (\n, \r) i el tabulador.
const FORBIDDEN_CONTROL = /[^\P{Cc}\n\r\t]/u;

export const CHAT_ERRORS = Object.freeze({
  INVALID_MESSAGE: 'Missatge no vàlid',
  UNKNOWN_TYPE: 'Tipus de missatge desconegut',
  INVALID_EVENT: 'Identificador d’esdeveniment no vàlid',
  INVALID_TEXT: `El text ha de tenir entre 1 i ${MAX_TEXT_LENGTH} caràcters, sense caràcters de control`,
  NOT_A_MEMBER: 'Només els assistents de l’esdeveniment poden escriure-hi',
  INTERNAL_ERROR: 'Error intern del servidor',
});

class ChatError extends Error {
  constructor(code) {
    super(CHAT_ERRORS[code]);
    this.chatCode = code;
  }
}

function logError(context, err) {
  console.error(`Temps real: ${context}`, JSON.stringify({ name: err?.name ?? 'Error', code: err?.code ?? null }));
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
  const clean = typeof text === 'string' ? text.trim().normalize('NFC') : '';
  const length = [...clean].length;
  if (length < 1 || length > MAX_TEXT_LENGTH || FORBIDDEN_CONTROL.test(clean)) throw new ChatError('INVALID_TEXT');
  return { eventId: eventId.toLowerCase(), text: clean };
}

export function isRoomMember(userId, eventId) {
  return Interaction.exists({ userId, eventId, type: 'attended' });
}

/**
 * Gestió de sales sobre el registre de connexions de realtime.js.
 * `broadcastToRoom` envia `payload` a tots els sockets oberts dels membres de la sala i retorna quants n'ha enviat.
 */
export function createChatRooms(registry) {
  async function broadcastToRoom(eventId, payload) {
    const memberIds = await Interaction.distinct('userId', { eventId, type: 'attended' });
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
    if (!await isRoomMember(ws.userId, eventId)) throw new ChatError('NOT_A_MEMBER');
    const chatMessage = {
      id: String(new mongoose.Types.ObjectId()),
      eventId,
      sender: { ...ws.profile },
      text,
      createdAt: new Date().toISOString(),
    };
    await broadcastToRoom(eventId, { type: 'message', message: chatMessage });
    return chatMessage;
  }

  async function handle(ws, data, isBinary) {
    let clientId;
    try {
      const message = parseClientMessage(data, isBinary);
      clientId = readClientId(message);
      if (message.type === 'auth') return; // un reintent d'auth del client ja autenticat no és un error
      if (message.type !== 'message') throw new ChatError('UNKNOWN_TYPE');
      const published = await publishMessage(ws, message);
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
