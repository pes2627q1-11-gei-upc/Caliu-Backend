import mongoose from 'mongoose';
import User from '../models/User.js';
import Session from '../models/Session.js';
import DeviceToken from '../models/DeviceToken.js';
import AccioModeracio, { MODERATION_ACTIONS } from '../models/AccioModeracio.js';
import { withModerationLog } from '../services/moderationLog.js';
import { httpError } from '../domain/httpError.js';
import {
  moderatedUser, moderationEntry, parseModerationLogQuery, validateReason,
} from '../domain/moderation.js';
import { adminUserView } from '../domain/adminUsers.js';
import { CLOSE } from '../sockets/realtime.js';

// Blocking and unblocking users (#322) and moderation log query (#324), HU #235.
// The routes already go through requireAuth and requireAdmin.

export function validateTarget(req, _res, next) {
  const { id } = req.params;
  if (!mongoose.isObjectIdOrHexString(id)) return next(httpError(400, 'Identificador no vàlid'));
  req.params.id = id.toLowerCase();
  next();
}

// When the conditional update matches nothing, a second read explains why.
async function notUpdated(id, explain) {
  const user = await User.findById(id).select('role block').lean();
  return user ? explain(user) : httpError(404, 'Usuari no trobat', 'USER_NOT_FOUND');
}

// Logs the action and applies it (see withModerationLog). If it is not applied, explains why (404 or 409).
async function moderate(req, action, apply, explain) {
  const reason = validateReason(req.body);
  const { id } = req.params;
  const user = await withModerationLog({ action, admin: req.user._id, user: id, reason }, (entry) => apply(id, entry));
  if (!user) throw await notUpdated(id, explain);
  return user;
}

// Deletes everything that keeps a blocked account open. Sessions are no longer valid (sessionVersion has changed):
// deleting them is cleanup, so an error here is only logged and the block stays in force.
async function closeEverything(req, userId) {
  try {
    await Promise.all([Session.deleteMany({ userId }), DeviceToken.deleteMany({ userId })]);
  } catch (err) {
    console.error('Bloqueig: no s’han pogut esborrar les sessions o els dispositius', err.name);
  }
  req.app.locals.realtime?.closeUserSockets(String(userId), CLOSE.ACCOUNT_BLOCKED);
}

export async function blockUser(req, res, next) {
  try {
    // A single atomic update: an administrator (or oneself) is never blocked, nor the same account twice.
    // Incrementing sessionVersion instantly invalidates all issued tokens, even before deleting the sessions.
    // The block stores the same reason, administrator and time as the log entry.
    const user = await moderate(req, 'block', (id, { reason, admin, at }) => User.findOneAndUpdate(
      { _id: id, role: { $ne: 'admin' }, block: { $exists: false } },
      { $set: { block: { reason, at, by: admin } }, $inc: { sessionVersion: 1 } },
      { new: true, runValidators: true },
    ).lean(), (found) => (found.role === 'admin'
      ? httpError(409, 'No es pot bloquejar un administrador', 'CANNOT_BLOCK_ADMIN')
      : httpError(409, 'L’usuari ja està bloquejat', 'USER_ALREADY_BLOCKED')));
    await closeEverything(req, user._id);
    res.json(moderatedUser(user));
  } catch (err) {
    next(err);
  }
}

export async function unblockUser(req, res, next) {
  try {
    const user = await moderate(req, 'unblock', (id) => User.findOneAndUpdate(
      { _id: id, block: { $exists: true } }, { $unset: { block: '' } }, { new: true },
    ).lean(), () => httpError(409, 'L’usuari no està bloquejat', 'USER_NOT_BLOCKED'));
    res.json(moderatedUser(user));
  } catch (err) {
    next(err);
  }
}

// A page of the log, from most recent to oldest, with the usernames of who did it and to whom.
async function moderationLogPage({ filter, page, limit, skip }) {
  const [entries, total] = await Promise.all([
    AccioModeracio.find(filter).sort({ at: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    AccioModeracio.countDocuments(filter),
  ]);
  const ids = [...new Set(entries.flatMap((entry) => [String(entry.admin), String(entry.user)]))];
  const people = ids.length ? await User.find({ _id: { $in: ids } }).select('username').lean() : [];
  const usernames = new Map(people.map((person) => [String(person._id), person.username ?? null]));
  return { items: entries.map((entry) => moderationEntry(entry, usernames)), page, limit, total };
}

// GET /admin/moderation-actions (#324): moderation log, filterable by affected user, administrator, action
// type and dates (#333).
export async function listModerationActions(req, res, next) {
  try {
    res.json(await moderationLogPage(parseModerationLogQuery(req.query, MODERATION_ACTIONS)));
  } catch (err) {
    next(err);
  }
}

// GET /admin/users/:id/moderation-actions (#333, HU #237): a user's history for their panel page,
// with their current status. If the account no longer exists, `user` is null but the history is kept.
export async function listUserModerationActions(req, res, next) {
  try {
    const parsed = parseModerationLogQuery(req.query, MODERATION_ACTIONS, { user: req.params.id });
    const [user, log] = await Promise.all([
      User.findById(parsed.filter.user).select('username email role block createdAt').lean(),
      moderationLogPage(parsed),
    ]);
    res.json({ user: user ? adminUserView(user) : null, ...log });
  } catch (err) {
    next(err);
  }
}
