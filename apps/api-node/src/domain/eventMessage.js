import Interaction from '../models/Interaction.js';
import { httpError } from './httpError.js';

// Common rules for event chat messages (#256, HU 64), whether they arrive via REST
// (POST /events/{id}/messages) or via the WebSocket (sockets/chatRooms.js).
export const MAX_TEXT_LENGTH = 1000;
// Forbidden Unicode controls, except line breaks (\n, \r) and the tab.
const FORBIDDEN_CONTROL = /[^\P{Cc}\n\r\t]/u;
// At least one visible character: neither spaces nor invisible format characters (e.g. U+200B or U+202E).
// Format characters are allowed inside the text (compound emojis use U+200D), but not alone (#258).
const VISIBLE = /[^\s\p{Cf}]/u;

// Clean text (trimmed, in NFC) or null if it is not valid. The length is counted in visible
// characters (an emoji counts as one), not in UTF-16 units.
export function cleanMessageText(text) {
  if (typeof text !== 'string') return null;
  const clean = text.trim().normalize('NFC');
  const length = [...clean].length;
  return length <= MAX_TEXT_LENGTH && VISIBLE.test(clean) && !FORBIDDEN_CONTROL.test(clean) ? clean : null;
}

// Room members (#253, HU 63): those who have marked «Hi aniré» ('going'), so future attendees can
// ask questions and coordinate before the event, and those who have checked in ('attended') even if they had not
// marked it. Membership is checked on every access and every message: whoever unmarks «Hi aniré» stops being a member.
export const ROOM_MEMBER_TYPES = Object.freeze(['going', 'attended']);

export function isRoomMember(userId, eventId) {
  return Interaction.exists({ userId, eventId, type: { $in: ROOM_MEMBER_TYPES } });
}

export function roomMemberIds(eventId) {
  return Interaction.distinct('userId', { eventId, type: { $in: ROOM_MEMBER_TYPES } });
}

// History pagination (#257): ?limit=1..100 (30 by default; a larger value is capped to 100) and
// ?before=<message id> to request earlier ones. A repeated parameter arrives as a list and is rejected.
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
