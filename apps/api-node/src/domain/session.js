import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { publicUser } from '../models/User.js';

// It is prepared and signed before writing; the full JWT is never stored.
export function prepareSession(userId, config, sessionVersion = 0) {
  const jti = randomBytes(32).toString('hex');
  const iat = Math.floor(Date.now() / 1000);
  const token = jwt.sign({ iat, sessionVersion }, config.secret, {
    algorithm: 'HS256', subject: String(userId), jwtid: jti, expiresIn: config.expiresIn,
    issuer: config.issuer, audience: config.audience,
  });
  return { token, jti, userId, expiresAt: new Date((iat + config.expiresIn) * 1000) };
}

export function sessionResponse(user, session, config) {
  return { user: publicUser(user), token: session.token, tokenType: 'Bearer', expiresIn: config.expiresIn };
}
