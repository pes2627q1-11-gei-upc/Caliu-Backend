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

// Bloquejar i desbloquejar usuaris (#322) i consulta del registre de moderació (#324), HU #235.
// Les rutes ja passen per requireAuth i requireAdmin.

export function validateTarget(req, _res, next) {
  const { id } = req.params;
  if (!mongoose.isObjectIdOrHexString(id)) return next(httpError(400, 'Identificador no vàlid'));
  req.params.id = id.toLowerCase();
  next();
}

// Quan l'actualització condicional no troba res, s'explica per què amb una segona lectura.
async function notUpdated(id, explain) {
  const user = await User.findById(id).select('role block').lean();
  return user ? explain(user) : httpError(404, 'Usuari no trobat', 'USER_NOT_FOUND');
}

// Registra l'acció i l'aplica (vegeu withModerationLog). Si no s'aplica, s'explica per què (404 o 409).
async function moderate(req, action, apply, explain) {
  const reason = validateReason(req.body);
  const { id } = req.params;
  const user = await withModerationLog({ action, admin: req.user._id, user: id, reason }, (entry) => apply(id, entry));
  if (!user) throw await notUpdated(id, explain);
  return user;
}

// Esborra tot el que manté obert un compte bloquejat. Les sessions ja no són vàlides (sessionVersion ha canviat):
// esborrar-les és neteja, així que un error aquí només es registra i el bloqueig continua vigent.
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
    // Un sol update atòmic: no es bloqueja mai un administrador (ni un mateix) ni dos cops el mateix compte.
    // Incrementar sessionVersion invalida a l'instant tots els tokens emesos, abans i tot d'esborrar les sessions.
    // El bloqueig desa el mateix motiu, administrador i moment que l'entrada del registre.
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

// Una pàgina del registre, del més recent al més antic, amb els usernames de qui l'ha fet i a qui.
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

// GET /admin/moderation-actions (#324): registre de moderació, filtrable per usuari afectat, administrador, tipus
// d'acció i dates (#333).
export async function listModerationActions(req, res, next) {
  try {
    res.json(await moderationLogPage(parseModerationLogQuery(req.query, MODERATION_ACTIONS)));
  } catch (err) {
    next(err);
  }
}

// GET /admin/users/:id/moderation-actions (#333, HU #237): historial d'un usuari per a la seva fitxa al panell,
// amb el seu estat actual. Si el compte ja no existeix, `user` és null però l'historial es conserva.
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
