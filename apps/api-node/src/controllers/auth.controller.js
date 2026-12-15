import { accountWrite } from '../services/accountWrites.js';
import { acceptedTerms } from '../domain/terms.js';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import User, { USERNAME_COLLATION } from '../models/User.js';
import Session from '../models/Session.js';
import DeviceToken from '../models/DeviceToken.js';
import { validateCredentials, normalizeNewUsername } from '../domain/userValidation.js';
import { getAuthConfig } from '../config/auth.js';
import { prepareSession, sessionResponse } from '../domain/session.js';
import { userConflict, usernameConflict } from '../domain/userConflict.js';

// Once per process, before accepting requests. Same cost as real accounts;
// a nonexistent email or username also runs bcrypt.compare without any credential hard-coded.
const DUMMY_HASH = bcrypt.hashSync(randomBytes(32).toString('hex'), 12);

export async function register(req, res, next) {
  try {
    const { email, password } = validateCredentials(req.body, true);
    const username = normalizeNewUsername(req.body.username);
    const terms = acceptedTerms(req.body.acceptedTermsVersion);
    const existingUsername = await User.exists({ username }).collation(USERNAME_COLLATION);
    if (existingUsername) throw usernameConflict();
    const config = getAuthConfig();
    const passwordHash = await bcrypt.hash(password, 12);
    const _id = new mongoose.Types.ObjectId();
    const session = prepareSession(_id, config);
    // Standalone: session first, account afterwards. If the session fails, there is no account.
    // An orphan session authenticates nobody and expires by TTL; we never delete accounts.
    await Session.create({ userId: _id, jti: session.jti, expiresAt: session.expiresAt });
    let user;
    try {
      user = await User.create({ _id, email, username, passwordHash, terms });
    } catch (err) {
      try { await Session.deleteOne({ userId: _id, jti: session.jti }); }
      catch { console.error('No s’ha pogut netejar una sessió òrfena'); }
      throw userConflict(err);
    }
    res.status(201).json(sessionResponse(user, session, config));
  } catch (err) {
    next(err);
  }
}

export async function login(req, res, next) {
  try {
    const { email, username, password } = validateCredentials(req.body);
    const config = getAuthConfig();
    const query = email !== undefined
      ? User.findOne({ email: String(email) })
      : User.findOne({ username: String(username) }).collation(USERNAME_COLLATION);
    const user = await query.select('+passwordHash');
    const matches = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user?.passwordHash || !matches) {
      return res.status(401).json({ error: 'Credencials incorrectes' });
    }
    // Only after checking the password: without credentials it is not revealed whether an account is blocked (#322).
    if (user.block) {
      return res.status(403).json({ error: 'El compte està bloquejat', code: 'ACCOUNT_BLOCKED' });
    }
    const session = prepareSession(user._id, config, user.sessionVersion);
    await accountWrite([user._id], () => Session.create({ userId: user._id, jti: session.jti, expiresAt: session.expiresAt }));
    res.json(sessionResponse(user, session, config));
  } catch (err) {
    next(err);
  }
}

export async function logout(req, res, next) {
  const { jti } = req.authSession;
  if (typeof jti !== 'string' || !/^[a-f0-9]{64}$/.test(jti)) {
    return res.status(400).json({ error: 'Identificador de sessió no vàlid' });
  }
  try {
    const result = await Session.deleteOne({
      userId: req.user._id, jti: String(jti), expiresAt: { $gt: new Date() },
    });
    if (result.deletedCount !== 1) return res.status(401).json({ error: 'Sessió no vàlida' });
    // This session's device stops receiving push notifications (#270).
    await DeviceToken.deleteMany({ userId: String(req.user._id), sessionJti: String(req.authSession.jti) });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}
