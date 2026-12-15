import User, { isAdmin } from '../models/User.js';
import Session from '../models/Session.js';
import { verifyAccessToken } from '../domain/auth.js';
import { httpError } from '../domain/httpError.js';

export function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

// Validates the JWT and checks in MongoDB that the user and the session are still valid. Returns null if the session
// is not valid; throws the verifyAccessToken httpError if the token is not. Also used by src/sockets (#262).
export async function authenticateAccessToken(token) {
  const payload = verifyAccessToken(token);
  // verifyAccessToken validates the types and the format before reaching MongoDB.
  const userId = String(payload.sub);
  const jti = String(payload.jti);
  const user = await User.findById(userId).lean();
  // A blocked account (#322) has no valid session, even if the session cleanup had failed.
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

// Always goes after requireAuth (#321). The role is read from the user that requireAuth has just loaded from
// MongoDB, not from the token: if someone's role is removed, they lose access on the next request.
export function requireAdmin(req, _res, next) {
  next(isAdmin(req.user) ? undefined : httpError(403, 'Cal ser administrador', 'ADMIN_REQUIRED'));
}

export function authenticateEventReader(req, res, next) {
  res.vary('Authorization');
  if (req.get('Authorization') === undefined) return next();
  res.set('Cache-Control', 'no-store');
  return requireAuth(req, res, next);
}
