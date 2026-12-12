import mongoose from 'mongoose';
import { invalid, validateFields } from './userValidation.js';
import { parsePositiveInt } from './userSearch.js';

// Moderació d'usuaris (HU #235). Motiu obligatori per bloquejar i desbloquejar (#322).
export const MAX_REASON_LENGTH = 500;

export function validateReason(body) {
  validateFields(body, ['reason']);
  const { reason } = body;
  if (typeof reason !== 'string' || !reason.trim()) throw invalid('Cal indicar el motiu');
  const trimmed = reason.trim();
  if (trimmed.length > MAX_REASON_LENGTH) throw invalid(`El motiu no pot superar els ${MAX_REASON_LENGTH} caràcters`);
  return trimmed;
}

// Vista d'un usuari per als administradors: sense correu ni cap camp intern.
export function moderatedUser(user) {
  return {
    id: String(user._id),
    username: user.username ?? null,
    role: user.role === 'admin' ? 'admin' : 'user',
    blocked: Boolean(user.block),
    block: user.block
      ? { reason: user.block.reason, at: new Date(user.block.at).toISOString(), by: String(user.block.by) }
      : null,
  };
}

// Paràmetres de GET /admin/moderation-actions (#324) i de l'historial d'un usuari (#333). Mateixa paginació que
// GET /users/search. Filtres: usuari afectat, administrador, tipus d'acció i interval de dates.
const LOG_PARAMS = ['userId', 'adminId', 'action', 'from', 'to', 'page', 'limit'];
const LOG_DEFAULT_LIMIT = 20;
const LOG_MAX_LIMIT = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
// Una data (2026-12-09) o una data i hora ISO 8601 amb zona (2026-12-09T10:00:00Z, ...+01:00).
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

// Valors nous, no els de la consulta: cap objecte de l'usuari pot arribar a MongoDB com a operador.
function objectIdParam(value, name) {
  if (typeof value !== 'string' || !mongoose.isObjectIdOrHexString(value)) throw invalid(`Paràmetre "${name}" invàlid`);
  return new mongoose.Types.ObjectId(String(value));
}

// El dia ha d'existir al calendari: Date.parse normalitza un dia inexistent (2026-02-30 seria el 2 de març) i
// desplaçaria el filtre. setUTCFullYear, i no Date.UTC, perquè els anys 0-99 no es converteixin en 1900-1999.
function isCalendarDate(value) {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// `to` amb només la data inclou tot aquell dia (UTC).
function dateParam(value, name, endOfDay) {
  const dateOnly = typeof value === 'string' && DATE_ONLY.test(value);
  if ((!dateOnly && !(typeof value === 'string' && DATE_TIME.test(value))) || !isCalendarDate(value)) {
    throw invalid(`Paràmetre "${name}" invàlid (data ISO 8601, p. ex. 2026-12-09 o 2026-12-09T10:00:00Z)`);
  }
  const ms = Date.parse(dateOnly ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(ms)) throw invalid(`Paràmetre "${name}" invàlid`);
  return new Date(dateOnly && endOfDay ? ms + DAY_MS - 1 : ms);
}

// `fixed.user`: l'usuari ja ve del camí (GET /admin/users/:id/moderation-actions), així que no s'accepta userId.
export function parseModerationLogQuery(query, actions, fixed = {}) {
  const allowed = fixed.user ? LOG_PARAMS.filter((key) => key !== 'userId') : LOG_PARAMS;
  if (Object.keys(query).some((key) => !allowed.includes(key))) throw invalid('Paràmetres no vàlids');
  const filter = {};
  if (fixed.user) filter.user = objectIdParam(fixed.user, 'id');
  else if (query.userId !== undefined) filter.user = objectIdParam(query.userId, 'userId');
  if (query.adminId !== undefined) filter.admin = objectIdParam(query.adminId, 'adminId');
  if (query.action !== undefined) {
    const action = actions.find((candidate) => candidate === query.action);
    if (!action) throw invalid(`Paràmetre "action" invàlid (${actions.join(', ')})`);
    filter.action = action;
  }
  const from = query.from === undefined ? null : dateParam(query.from, 'from', false);
  const to = query.to === undefined ? null : dateParam(query.to, 'to', true);
  if (from && to && from > to) throw invalid('"from" ha de ser anterior a "to"');
  if (from || to) filter.at = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  const page = query.page === undefined ? 1 : parsePositiveInt(query.page, 'page');
  const limit = Math.min(query.limit === undefined ? LOG_DEFAULT_LIMIT : parsePositiveInt(query.limit, 'limit'), LOG_MAX_LIMIT);
  return { filter, page, limit, skip: (page - 1) * limit };
}

// Un element del registre. Els usernames poden ser null si el compte ja no existeix.
export function moderationEntry(entry, usernames) {
  const person = (id) => ({ id: String(id), username: usernames.get(String(id)) ?? null });
  return {
    id: String(entry._id),
    action: entry.action,
    reason: entry.reason,
    at: new Date(entry.at).toISOString(),
    admin: person(entry.admin),
    user: person(entry.user),
  };
}
