import { accountWrite } from '../services/accountWrites.js';
import { OAuth2Client } from 'google-auth-library';
import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import Session from '../models/Session.js';
import { normalizeEmail, normalizeNewUsername, validateFields } from '../domain/userValidation.js';
import { acceptedTerms } from '../domain/terms.js';
import { userConflict } from '../domain/userConflict.js';
import { getAuthConfig } from '../config/auth.js';
import { prepareSession, sessionResponse } from '../domain/session.js';

const client = new OAuth2Client();
export async function googleLogin(req, res, next) {
  try {
    validateFields(req.body, ['idToken', 'username', 'acceptedTermsVersion', 'password']);
    const { idToken, password } = req.body;
    const audience = process.env.GOOGLE_WEB_CLIENT_ID;
    if (!audience) return res.status(503).json({ error: 'Login amb Google sense configurar' });
    if (typeof idToken !== 'string' || !idToken) return res.status(400).json({ error: 'Falta el token de Google' });
    let claims;
    try {
      claims = (await client.verifyIdToken({ idToken, audience })).getPayload();
    } catch {
      return res.status(401).json({ error: 'No s’ha pogut verificar el token de Google' });
    }
    if (!claims?.sub || claims.email_verified !== true) return res.status(401).json({ error: 'Identitat no verificada' });
    const config = getAuthConfig();
    const email = normalizeEmail(claims.email);
    let user = await User.findOne({ googleSubject: claims.sub });
    let created = false;
    if (!user) {
      const existing = await User.findOne({ email }).select('+passwordHash');
      if (existing) {
        if (!(existing.passwordHash && typeof password === 'string' && await bcrypt.compare(password, existing.passwordHash))) {
          return res.status(403).json({ error: 'Cal confirmar la contrasenya del compte per vincular-lo' });
        }
        user = await User.findOneAndUpdate({ _id: existing._id, email, passwordHash: existing.passwordHash, googleSubject: { $in: [null, claims.sub] } },
          { $set: { googleSubject: claims.sub } }, { new: true });
        if (!user) return res.status(409).json({ error: 'El compte ja està vinculat' });
      } else {
        if (req.body.username === undefined) {
          return res.status(409).json({ code: 'GOOGLE_REGISTRATION_REQUIRED', error: 'Tria un nom d’usuari i accepta els termes' });
        }
        const username = normalizeNewUsername(req.body.username);
        const terms = acceptedTerms(req.body.acceptedTermsVersion);
        user = await User.create({ email, username, terms, googleSubject: claims.sub,
          displayName: claims.name, avatarUrl: claims.picture });
        created = true;
      }
    }
    // Un compte bloquejat (#322) tampoc entra amb Google: mateixa resposta que el login amb contrasenya.
    if (user.block) return res.status(403).json({ error: 'El compte està bloquejat', code: 'ACCOUNT_BLOCKED' });
    const session = prepareSession(user._id, config, user.sessionVersion);
    await accountWrite([user._id], () => Session.create({ userId: user._id, jti: session.jti, expiresAt: session.expiresAt }));
    res.status(created ? 201 : 200).json(sessionResponse(user, session, config));
  } catch (err) {
    next(userConflict(err));
  }
}
