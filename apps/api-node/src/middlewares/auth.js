import User, { isAdmin } from '../models/User.js';
import Session from '../models/Session.js';
import { verifyAccessToken } from '../domain/auth.js';
import { httpError } from '../domain/httpError.js';

export function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

// Valida el JWT i comprova a MongoDB que l'usuari i la sessió segueixen vigents. Retorna null si la sessió
// no és vàlida; llança l'httpError de verifyAccessToken si el token no ho és. També l'usa src/sockets (#262).
export async function authenticateAccessToken(token) {
  const payload = verifyAccessToken(token);
  // verifyAccessToken valida els tipus i el format abans d'arribar a MongoDB.
  const userId = String(payload.sub);
  const jti = String(payload.jti);
  const user = await User.findById(userId).lean();
  // Un compte bloquejat (#322) no té cap sessió vàlida, encara que la neteja de sessions hagués fallat.
  if (!user || user.block || (user.sessionVersion ?? 0) !== (payload.sessionVersion ?? 0)) return null;
  const session = await Session.exists({
    jti, userId, expiresAt: { $gt: new Date() },
  });
  return session ? { user, payload } : null;
}

export async function requireAuth(req, res, next) {
  const match = /^Bearer ([^\s]+)$/i.exec(req.get('Authorization') ?? '');
  if (!match) return res.status(401).json({ error: 'Autenticació requerida' });
  try {
    const auth = await authenticateAccessToken(match[1]);
    if (!auth) return res.status(401).json({ error: 'Sessió no vàlida' });
    req.user = auth.user;
    req.authSession = { jti: auth.payload.jti };
    next();
  } catch (err) {
    next(err);
  }
}

// Va sempre després de requireAuth (#321). El rol es llegeix de l'usuari que requireAuth acaba de carregar de
// MongoDB, no del token: si es treu el rol a algú, deixa de tenir accés a la petició següent.
export function requireAdmin(req, _res, next) {
  next(isAdmin(req.user) ? undefined : httpError(403, 'Cal ser administrador', 'ADMIN_REQUIRED'));
}

export function authenticateEventReader(req, res, next) {
  res.vary('Authorization');
  if (req.get('Authorization') === undefined) return next();
  res.set('Cache-Control', 'no-store');
  return requireAuth(req, res, next);
}
