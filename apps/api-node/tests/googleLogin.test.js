import { jest } from '@jest/globals';
import { OAuth2Client } from 'google-auth-library';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Session from '../src/models/Session.js';
import { authRateLimitStore } from '../src/middlewares/authRateLimit.js';

let verify;
const claims = { sub: 'google-sub', email: 'google@gmail.com', email_verified: true };
const account = { _id: '64b7f0c2a1b2c3d4e5f60718', email: claims.email, username: 'quim', preferences: [] };
const login = (extra = {}) => request(app).post('/auth/google').send({ idToken: 'signed', ...extra });
beforeEach(() => {
  authRateLimitStore.resetAll();
  process.env.GOOGLE_WEB_CLIENT_ID = 'web-test';
  process.env.TERMS_VERSION = 'v-test';
  process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-characters';
  verify = jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({ getPayload: () => claims });
  jest.spyOn(User, 'findOne').mockResolvedValue(account);
  jest.spyOn(Session, 'create').mockResolvedValue({});
});
afterEach(() => jest.restoreAllMocks());
it('emet la sessió Caliu per al subject verificat', async () => {
  const response = await login();
  expect(response.status).toBe(200);
  expect(response.body.token).toBeTruthy();
  expect(verify).toHaveBeenCalledWith({ idToken: 'signed', audience: 'web-test' });
});
it('rebutja el token abans de consultar el compte', async () => {
  verify.mockRejectedValue(new Error('token invàlid'));
  expect((await login()).status).toBe(401);
  expect(User.findOne).not.toHaveBeenCalled();
});
it('crea el compte amb consentiment i sense password local', async () => {
  User.findOne.mockResolvedValueOnce(null).mockReturnValueOnce({ select: async () => null });
  const create = jest.spyOn(User, 'create').mockResolvedValue(account);
  expect((await login({ username: 'quim', acceptedTermsVersion: 'v-test' })).status).toBe(201);
  expect(create.mock.calls[0][0]).toMatchObject({ googleSubject: claims.sub, terms: { version: 'v-test' } });
  expect(create.mock.calls[0][0]).not.toHaveProperty('passwordHash');
});
it('exigeix la contrasenya local també per a Gmail abans de vincular el compte', async () => {
  const local = { ...account, passwordHash: await bcrypt.hash('clau-local-test', 4) };
  const link = jest.spyOn(User, 'findOneAndUpdate').mockResolvedValue(account);
  for (const password of [undefined, 'incorrecta', 'clau-local-test']) {
    User.findOne.mockResolvedValueOnce(null).mockReturnValueOnce({ select: async () => local });
    const response = await login({ password });
    if (password === 'clau-local-test') expect(response.status).toBe(200);
    else {
      expect(response.status).toBe(403);
      expect(link).not.toHaveBeenCalled();
      expect(Session.create).not.toHaveBeenCalled();
    }
  }
  expect(link).toHaveBeenCalledTimes(1);
});

it('indica al frontend quan cal obrir la tria de username', async () => {
  User.findOne.mockResolvedValueOnce(null).mockReturnValueOnce({ select: async () => null });
  const result = await login();
  expect(result.status).toBe(409);
  expect(result.body.code).toBe('GOOGLE_REGISTRATION_REQUIRED');
  expect(Session.create).not.toHaveBeenCalled();
});
it('exigeix prova del compte local si Google no gestiona el domini', async () => {
  verify.mockResolvedValue({ getPayload: () => ({ ...claims, email: 'usuari@example.cat' }) });
  User.findOne.mockResolvedValueOnce(null).mockReturnValueOnce({ select: async () => account });
  expect((await login()).status).toBe(403);
  expect(Session.create).not.toHaveBeenCalled();
});
