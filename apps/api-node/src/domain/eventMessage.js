import Interaction from '../models/Interaction.js';

// Regles comunes dels missatges del xat d'un esdeveniment (#256, HU 64), tant si arriben per REST
// (POST /events/{id}/messages) com pel WebSocket (sockets/chatRooms.js).
export const MAX_TEXT_LENGTH = 1000;
// Controls Unicode prohibits, excepte els salts de línia (\n, \r) i el tabulador.
const FORBIDDEN_CONTROL = /[^\P{Cc}\n\r\t]/u;

// Text net (sense espais al voltant, en NFC) o null si no és vàlid. La longitud es compta en caràcters
// visibles (un emoji compta com un), no en unitats UTF-16.
export function cleanMessageText(text) {
  if (typeof text !== 'string') return null;
  const clean = text.trim().normalize('NFC');
  const length = [...clean].length;
  return length >= 1 && length <= MAX_TEXT_LENGTH && !FORBIDDEN_CONTROL.test(clean) ? clean : null;
}

// Membres de la sala (#253, HU 63): qui ha marcat «Hi aniré» ('going'), perquè els futurs assistents puguin
// resoldre dubtes i coordinar-se abans de l'acte, i qui hi ha fet check-in ('attended') encara que no ho hagués
// marcat. La pertinença es consulta a cada accés i a cada missatge: qui desmarca «Hi aniré» en deixa de ser membre.
export const ROOM_MEMBER_TYPES = Object.freeze(['going', 'attended']);

export function isRoomMember(userId, eventId) {
  return Interaction.exists({ userId, eventId, type: { $in: ROOM_MEMBER_TYPES } });
}

export function roomMemberIds(eventId) {
  return Interaction.distinct('userId', { eventId, type: { $in: ROOM_MEMBER_TYPES } });
}
