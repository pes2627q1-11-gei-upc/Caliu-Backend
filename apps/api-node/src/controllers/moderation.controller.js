import mongoose from 'mongoose';
import User from '../models/User.js';
import Session from '../models/Session.js';
import DeviceToken from '../models/DeviceToken.js';
import { httpError } from '../domain/httpError.js';
import { moderatedUser, validateReason } from '../domain/moderation.js';
import { CLOSE } from '../sockets/realtime.js';

// Bloquejar i desbloquejar usuaris (#322, HU #235). Les rutes ja passen per requireAuth i requireAdmin.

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
    const reason = validateReason(req.body);
    const { id } = req.params;
    // Un sol update atòmic: no es bloqueja mai un administrador (ni un mateix) ni dos cops el mateix compte.
    // Incrementar sessionVersion invalida a l'instant tots els tokens emesos, abans i tot d'esborrar les sessions.
    const user = await User.findOneAndUpdate(
      { _id: id, role: { $ne: 'admin' }, block: { $exists: false } },
      { $set: { block: { reason, at: new Date(), by: req.user._id } }, $inc: { sessionVersion: 1 } },
      { new: true, runValidators: true },
    ).lean();
    if (!user) {
      throw await notUpdated(id, (found) => (found.role === 'admin'
        ? httpError(409, 'No es pot bloquejar un administrador', 'CANNOT_BLOCK_ADMIN')
        : httpError(409, 'L’usuari ja està bloquejat', 'USER_ALREADY_BLOCKED')));
    }
    await closeEverything(req, user._id);
    res.json(moderatedUser(user));
  } catch (err) {
    next(err);
  }
}

export async function unblockUser(req, res, next) {
  try {
    validateReason(req.body);
    const { id } = req.params;
    const user = await User.findOneAndUpdate(
      { _id: id, block: { $exists: true } }, { $unset: { block: '' } }, { new: true },
    ).lean();
    if (!user) throw await notUpdated(id, () => httpError(409, 'L’usuari no està bloquejat', 'USER_NOT_BLOCKED'));
    res.json(moderatedUser(user));
  } catch (err) {
    next(err);
  }
}
