import mongoose from 'mongoose';
import User from '../models/User.js';
import Session from '../models/Session.js';
import DeviceToken from '../models/DeviceToken.js';
import AccioModeracio, { MODERATION_ACTIONS } from '../models/AccioModeracio.js';
import { httpError } from '../domain/httpError.js';
import {
  moderatedUser, moderationEntry, parseModerationLogQuery, validateReason,
} from '../domain/moderation.js';
import { CLOSE } from '../sockets/realtime.js';

// Bloquejar i desbloquejar usuaris (#322) i registre de moderació (#324), HU #235.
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

async function discard(entry) {
  try {
    await AccioModeracio.deleteOne({ _id: entry._id });
  } catch (err) {
    console.error('Moderació: no s’ha pogut esborrar una entrada del registre d’una acció no aplicada', err.name);
  }
}

// Cada acció queda registrada (#324). Sense transaccions (MongoDB pot ser standalone), l'ordre és: primer el
// registre i després el canvi. Si el canvi no s'aplica (404, 409 o error), l'entrada s'esborra. Així no hi pot
// haver mai un bloqueig sense registrar; com a molt, si també fallés aquest esborrat, una entrada de més.
async function moderate(req, action, apply, explain) {
  const reason = validateReason(req.body);
  const { id } = req.params;
  const entry = await AccioModeracio.create({ action, admin: req.user._id, user: id, reason, at: new Date() });
  let user;
  try {
    user = await apply(id, entry);
  } catch (err) {
    await discard(entry);
    throw err;
  }
  if (!user) {
    await discard(entry);
    throw await notUpdated(id, explain);
  }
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

// GET /admin/moderation-actions (#324): registre de moderació, del més recent al més antic, filtrable per usuari
// afectat i per tipus d'acció.
export async function listModerationActions(req, res, next) {
  try {
    const { filter, page, limit, skip } = parseModerationLogQuery(req.query, MODERATION_ACTIONS);
    const [entries, total] = await Promise.all([
      AccioModeracio.find(filter).sort({ at: -1, _id: -1 }).skip(skip).limit(limit).lean(),
      AccioModeracio.countDocuments(filter),
    ]);
    const ids = [...new Set(entries.flatMap((entry) => [String(entry.admin), String(entry.user)]))];
    const people = ids.length ? await User.find({ _id: { $in: ids } }).select('username').lean() : [];
    const usernames = new Map(people.map((person) => [String(person._id), person.username ?? null]));
    res.json({ items: entries.map((entry) => moderationEntry(entry, usernames)), page, limit, total });
  } catch (err) {
    next(err);
  }
}
