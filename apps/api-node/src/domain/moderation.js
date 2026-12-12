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

// Paràmetres de GET /admin/moderation-actions (#324). Mateixa paginació que GET /users/search.
const LOG_PARAMS = ['userId', 'action', 'page', 'limit'];
const LOG_DEFAULT_LIMIT = 20;
const LOG_MAX_LIMIT = 50;

export function parseModerationLogQuery(query, actions) {
  if (Object.keys(query).some((key) => !LOG_PARAMS.includes(key))) throw invalid('Paràmetres no vàlids');
  const filter = {};
  if (query.userId !== undefined) {
    if (typeof query.userId !== 'string' || !mongoose.isObjectIdOrHexString(query.userId)) {
      throw invalid('Paràmetre "userId" invàlid');
    }
    // Valors nous, no els de la consulta: cap objecte de l'usuari pot arribar a MongoDB com a operador.
    filter.user = new mongoose.Types.ObjectId(String(query.userId));
  }
  if (query.action !== undefined) {
    const action = actions.find((candidate) => candidate === query.action);
    if (!action) throw invalid(`Paràmetre "action" invàlid (${actions.join(', ')})`);
    filter.action = action;
  }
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
