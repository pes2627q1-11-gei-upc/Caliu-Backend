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
const TEST_ENV = {
  GOOGLE_WEB_CLIENT_ID: 'web-test',
  TERMS_VERSION: 'v-test',
  JWT_SECRET: 'test-secret-with-more-than-thirty-two-characters',
};
const savedEnv = Object.fromEntries(Object.keys(TEST_ENV).map((name) => [name, process.env[name]]));
beforeEach(() => {
  authRateLimitStore.resetAll();
  Object.assign(process.env, TEST_ENV);
  verify = jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({ getPayload: () => claims });
  jest.spyOn(User, 'findOne').mockResolvedValue(account);
  jest.spyOn(Session, 'create').mockResolvedValue({});
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});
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

it('un registre amb Google amb una versió dels termes antiga respon TERMS_VERSION_MISMATCH', async () => {
  User.findOne.mockResolvedValueOnce(null).mockReturnValueOnce({ select: async () => null });
  const create = jest.spyOn(User, 'create');
  const res = await login({ username: 'quim', acceptedTermsVersion: 'v-antiga' });
  expect(res.status).toBe(400);
  expect(res.body.code).toBe('TERMS_VERSION_MISMATCH');
  expect(create).not.toHaveBeenCalled();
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
it('exigeix la contrasenya del compte local també si Google no gestiona el domini', async () => {
  verify.mockResolvedValue({ getPayload: () => ({ ...claims, email: 'usuari@example.cat' }) });
  const local = { ...account, email: 'usuari@example.cat', passwordHash: await bcrypt.hash('clau-local-test', 4) };
  User.findOne.mockResolvedValueOnce(null).mockReturnValueOnce({ select: async () => local });
  expect((await login()).status).toBe(403);
  expect(Session.create).not.toHaveBeenCalled();
});

// Un compte de Google amb el mateix correu no pot entrar a un compte local sense la seva contrasenya.
it('identifica el compte pel sub de Google, no pel correu', async () => {
  const local = { ...account, passwordHash: await bcrypt.hash('clau-local-test', 4) };
  const link = jest.spyOn(User, 'findOneAndUpdate');
  User.findOne.mockResolvedValueOnce(null).mockReturnValueOnce({ select: async () => local });
  expect((await login()).status).toBe(403);
  expect(User.findOne.mock.calls[0][0]).toEqual({ googleSubject: claims.sub });
  expect(link).not.toHaveBeenCalled();
  expect(Session.create).not.toHaveBeenCalled();
});

it.each([
  ['amb el correu sense verificar', { ...claims, email_verified: false }],
  ['amb email_verified com a text', { ...claims, email_verified: 'true' }],
  ['sense sub', { email: claims.email, email_verified: true }],
])('rebutja el token %s sense consultar el compte', async (_name, payload) => {
  verify.mockResolvedValue({ getPayload: () => payload });
  expect((await login()).status).toBe(401);
  expect(User.findOne).not.toHaveBeenCalled();
});

it('respon 503 sense verificar el token si falta GOOGLE_WEB_CLIENT_ID', async () => {
  delete process.env.GOOGLE_WEB_CLIENT_ID;
  const response = await login();
  expect(response.status).toBe(503);
  expect(response.body).toEqual({ error: 'Login amb Google sense configurar' });
  expect(verify).not.toHaveBeenCalled();
});

it('només vincula si el compte no té cap altre sub de Google i respon 409 si ja en té', async () => {
  const local = { ...account, passwordHash: await bcrypt.hash('clau-local-test', 4) };
  const link = jest.spyOn(User, 'findOneAndUpdate').mockResolvedValue(null);
  User.findOne.mockResolvedValueOnce(null).mockReturnValueOnce({ select: async () => local });
  expect((await login({ password: 'clau-local-test' })).status).toBe(409);
  expect(link.mock.calls[0][0]).toMatchObject({ _id: local._id, googleSubject: { $in: [null, claims.sub] } });
  expect(link.mock.calls[0][1]).toEqual({ $set: { googleSubject: claims.sub } });
  expect(Session.create).not.toHaveBeenCalled();
});

it('un compte bloquejat (#322) no pot entrar amb Google ni rep cap sessió', async () => {
  User.findOne.mockResolvedValue({ ...account, block: { reason: 'Spam', at: new Date(), by: account._id } });
  const res = await login();
  expect(res.status).toBe(403);
  expect(res.body).toEqual({ error: 'El compte està bloquejat', code: 'ACCOUNT_BLOCKED' });
  expect(res.body).not.toHaveProperty('token');
  expect(Session.create).not.toHaveBeenCalled();
});
