import Interaction from '../models/Interaction.js';
import { httpError } from './httpError.js';

// Regles comunes dels missatges del xat d'un esdeveniment (#256, HU 64), tant si arriben per REST
// (POST /events/{id}/messages) com pel WebSocket (sockets/chatRooms.js).
export const MAX_TEXT_LENGTH = 1000;
// Controls Unicode prohibits, excepte els salts de línia (\n, \r) i el tabulador.
const FORBIDDEN_CONTROL = /[^\P{Cc}\n\r\t]/u;
// Almenys un caràcter que es vegi: ni espais ni caràcters de format invisibles (p. ex. U+200B o U+202E).
// Els de format es permeten dins del text (els emojis compostos fan servir U+200D), però no sols (#258).
const VISIBLE = /[^\s\p{Cf}]/u;

// Text net (sense espais al voltant, en NFC) o null si no és vàlid. La longitud es compta en caràcters
// visibles (un emoji compta com un), no en unitats UTF-16.
export function cleanMessageText(text) {
  if (typeof text !== 'string') return null;
  const clean = text.trim().normalize('NFC');
  const length = [...clean].length;
  return length <= MAX_TEXT_LENGTH && VISIBLE.test(clean) && !FORBIDDEN_CONTROL.test(clean) ? clean : null;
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

// Paginació de l'historial (#257): ?limit=1..100 (per defecte 30; un valor més gran es limita a 100) i
// ?before=<id d'un missatge> per demanar els anteriors. Un paràmetre repetit arriba com a llista i es rebutja.
export const DEFAULT_PAGE_SIZE = 30;
export const MAX_PAGE_SIZE = 100;

export function parseMessagePage(query) {
  if (Object.keys(query).some((key) => !['limit', 'before'].includes(key))) {
    throw httpError(400, 'Paràmetres no vàlids: només s’admeten "limit" i "before"');
  }
  const { limit, before } = query;
  if (limit !== undefined && (typeof limit !== 'string' || !/^[1-9]\d{0,5}$/.test(limit))) {
    throw httpError(400, 'Paràmetre "limit" no vàlid (enter >= 1)');
  }
  if (before !== undefined && (typeof before !== 'string' || !/^[a-f0-9]{24}$/i.test(before))) {
    throw httpError(400, 'Paràmetre "before" no vàlid', 'INVALID_CURSOR');
  }
  return {
    limit: limit === undefined ? DEFAULT_PAGE_SIZE : Math.min(Number(limit), MAX_PAGE_SIZE),
    before: before?.toLowerCase(),
  };
}
