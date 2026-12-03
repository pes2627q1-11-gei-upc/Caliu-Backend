import jwt from 'jsonwebtoken';
import { getAuthConfig } from '../config/auth.js';
import { httpError } from './httpError.js';

export function verifyAccessToken(token) {
  if (token !== null && typeof token === 'object') {
    throw httpError(400, 'Token no vàlid');
  }
  if (typeof token !== 'string' || token.trim() === '') {
    throw httpError(401, 'Autenticació requerida');
  }

  const config = getAuthConfig();
  let payload;
  try {
    payload = jwt.verify(token, config.secret, {
      algorithms: ['HS256'],
      issuer: config.issuer,
      audience: config.audience,
    });
  } catch (err) {
    if (err instanceof jwt.JsonWebTokenError || err instanceof jwt.NotBeforeError) {
      // La causa no surt a la resposta HTTP; el servidor de temps real la fa servir per distingir un token caducat.
      throw httpError(401, 'Sessió no vàlida', undefined, err);
    }
    throw err;
  }

  if (payload && (typeof payload.sub === 'object' || typeof payload.jti === 'object')) {
    throw httpError(400, 'Identificadors de sessió no vàlids');
  }
  if (!payload || typeof payload.sub !== 'string' || !/^[a-f0-9]{24}$/i.test(payload.sub)
    || !Number.isSafeInteger(payload.exp) || typeof payload.jti !== 'string'
    || !/^[a-f0-9]{64}$/.test(payload.jti)) {
    throw httpError(401, 'Sessió no vàlida');
  }
  return payload;
}
