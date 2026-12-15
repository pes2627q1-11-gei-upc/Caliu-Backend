import mongoose from 'mongoose';
import { invalid, validateFields } from './userValidation.js';
import { parsePositiveInt } from './userSearch.js';

// User moderation (HU #235). Mandatory reason to block and unblock (#322).
export const MAX_REASON_LENGTH = 500;

export function validateReason(body) {
  validateFields(body, ['reason']);
  const { reason } = body;
  if (typeof reason !== 'string' || !reason.trim()) throw invalid('Cal indicar el motiu');
  const trimmed = reason.trim();
  if (trimmed.length > MAX_REASON_LENGTH) throw invalid(`El motiu no pot superar els ${MAX_REASON_LENGTH} caràcters`);
  return trimmed;
}

// A user view for administrators: without email or any internal field.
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

// GET /admin/moderation-actions (#324) and user history (#333) parameters. Same pagination as
// GET /users/search. Filters: affected user, administrator, action type and date range.
const LOG_PARAMS = ['userId', 'adminId', 'action', 'from', 'to', 'page', 'limit'];
const LOG_DEFAULT_LIMIT = 20;
const LOG_MAX_LIMIT = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
// A date (2026-12-09) or an ISO 8601 date and time with zone (2026-12-09T10:00:00Z, ...+01:00).
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

// New values, not those from the query: no user object can reach MongoDB as an operator.
function objectIdParam(value, name) {
  if (typeof value !== 'string' || !mongoose.isObjectIdOrHexString(value)) throw invalid(`Paràmetre "${name}" invàlid`);
  return new mongoose.Types.ObjectId(String(value));
}

// The day must exist in the calendar: Date.parse normalizes a nonexistent day (2026-02-30 would be 2 March) and
// would shift the filter. setUTCFullYear, and not Date.UTC, so that years 0-99 are not turned into 1900-1999.
function isCalendarDate(value) {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// `to` with only the date includes that whole day (UTC).
function dateParam(value, name, endOfDay) {
  const dateOnly = typeof value === 'string' && DATE_ONLY.test(value);
  if ((!dateOnly && !(typeof value === 'string' && DATE_TIME.test(value))) || !isCalendarDate(value)) {
    throw invalid(`Paràmetre "${name}" invàlid (data ISO 8601, p. ex. 2026-12-09 o 2026-12-09T10:00:00Z)`);
  }
  const ms = Date.parse(dateOnly ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(ms)) throw invalid(`Paràmetre "${name}" invàlid`);
  return new Date(dateOnly && endOfDay ? ms + DAY_MS - 1 : ms);
}

// `fixed.user`: the user already comes from the path (GET /admin/users/:id/moderation-actions), so userId is not
// accepted.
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

// A log item. Usernames may be null if the account no longer exists.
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
