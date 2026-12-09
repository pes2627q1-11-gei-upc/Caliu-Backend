import { invalid, validateFields } from './userValidation.js';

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
