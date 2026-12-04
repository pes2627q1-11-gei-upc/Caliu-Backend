import bcrypt from 'bcryptjs';
import { OAuth2Client } from 'google-auth-library';
import User from '../models/User.js';

const google = new OAuth2Client();

export async function confirmAccount(userId, body) {
  const user = await User.findById(userId).select('+passwordHash');
  if (!user || !body) return false;
  if (typeof body.password === 'string' && user.passwordHash) {
    return bcrypt.compare(body.password, user.passwordHash);
  }
  const audience = process.env.GOOGLE_WEB_CLIENT_ID;
  if (!audience || !user.googleSubject || typeof body.idToken !== 'string') return false;
  try {
    const ticket = await google.verifyIdToken({ idToken: body.idToken, audience });
    const claims = ticket.getPayload();
    const age = Math.floor(Date.now() / 1000) - claims.iat;
    return claims.sub === user.googleSubject && Number.isInteger(claims.iat) && age >= 0 && age <= 300;
  } catch {
    return false;
  }
}
