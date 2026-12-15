import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import User, { isAdmin, publicUser, USER_ROLES } from '../src/models/User.js';
import Session from '../src/models/Session.js';
import Warning from '../src/models/Warning.js';
import AccioModeracio from '../src/models/AccioModeracio.js';
import { authRateLimitStore } from '../src/middlewares/authRateLimit.js';
import { parseRoleArgs, runRoleCommand, setUserRole } from '../src/scripts/setUserRole.js';
import app from '../src/app.js';

// User role and administrator middleware (#321). Mocked models: no MongoDB connection.
const SECRET = 'caliu-test-only-secret-with-at-least-32-bytes';
const PASSWORD = 'Contrasenya-de-prova-42';
const ID = '64b7f0c2a1b2c3d4e5f60718';
const JTI = 'a'.repeat(64);
const originalSecret = process.env.JWT_SECRET;
const originalTtl = process.env.JWT_TTL_SECONDS;
const originalTerms = process.env.TERMS_VERSION;
let user;
let passwordHash;

function token(claims = {}) {
  return jwt.sign({ jti: JTI, ...claims }, SECRET, {
    algorithm: 'HS256', subject: ID, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
  });
}
const asUser = (req, claims) => req.auth(token(claims), { type: 'bearer' });

beforeAll(async () => { passwordHash = await bcrypt.hash(PASSWORD, 4); });
beforeEach(() => {
  authRateLimitStore.resetAll();
  process.env.JWT_SECRET = SECRET;
  process.env.JWT_TTL_SECONDS = '3600';
  process.env.TERMS_VERSION = 'test-v1';
  user = { _id: ID, email: 'prova@example.cat', username: 'Prova_42', preferences: [], sessionVersion: 0 };
  jest.spyOn(User, 'findById').mockImplementation(() => ({ lean: async () => user && { ...user } }));
  jest.spyOn(User, 'findOne').mockImplementation(() => ({ select: async () => user && { ...user, passwordHash } }));
  jest.spyOn(User, 'create').mockImplementation(async (data) => ({ preferences: [], ...data }));
  jest.spyOn(User, 'exists').mockReturnValue({ collation: jest.fn().mockResolvedValue(null) });
  jest.spyOn(User, 'findOneAndUpdate').mockResolvedValue(null);
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(Session, 'create').mockImplementation(async (data) => data);
});
afterEach(() => { jest.restoreAllMocks(); });
afterAll(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
  if (originalTtl === undefined) delete process.env.JWT_TTL_SECONDS;
  else process.env.JWT_TTL_SECONDS = originalTtl;
  if (originalTerms === undefined) delete process.env.TERMS_VERSION;
  else process.env.TERMS_VERSION = originalTerms;
});

describe('#321 model: rol de l\'usuari', () => {
  it('els rols vàlids són user i admin, i un compte nou és user', () => {
    expect(USER_ROLES).toEqual(['user', 'admin']);
    const doc = new User({ email: 'nou@example.cat', username: 'Nou_1', passwordHash: 'x' });
    expect(doc.role).toBe('user');
    expect(doc.validateSync()).toBeUndefined();
  });

  it.each(['superadmin', 'Admin', ''])('rebutja el rol %p en validar', (role) => {
    const doc = new User({ email: 'nou@example.cat', username: 'Nou_1', passwordHash: 'x', role });
    expect(doc.validateSync()?.errors.role).toBeDefined();
  });

  it.each([
    [{ role: 'admin' }, true],
    [{ role: 'user' }, false],
    [{}, false], // old account, without the field
    [{ role: 'Admin' }, false],
    [{ role: ['admin'] }, false],
    [null, false],
  ])('isAdmin(%p) és %p', (value, expected) => {
    expect(isAdmin(value)).toBe(expected);
  });

  it('publicUser exposa el rol perquè l\'app sàpiga si ha de mostrar la moderació', () => {
    expect(publicUser({ ...user, role: 'admin' }).role).toBe('admin');
    expect(publicUser(user).role).toBe('user');
    expect(publicUser({ ...user, role: 'internal' }).role).toBe('user');
  });
});

describe('#321 requireAdmin: només els administradors passen de /admin', () => {
  it('sense token, 401 abans de mirar el rol', async () => {
    const res = await request(app).get('/admin/qualsevol');
    expect(res.status).toBe(401);
    expect(User.findById).not.toHaveBeenCalled();
  });

  it.each([
    ['user', { role: 'user' }],
    ['un compte antic sense rol', {}],
    ['un rol amb majúscules', { role: 'Admin' }],
  ])('%s rep 403 amb el codi ADMIN_REQUIRED', async (_label, fields) => {
    user = { ...user, ...fields };
    const res = await asUser(request(app).get('/admin/qualsevol'));
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Cal ser administrador', code: 'ADMIN_REQUIRED' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('el 403 també cobreix qualsevol mètode i ruta de /admin', async () => {
    for (const method of ['get', 'post', 'patch', 'delete']) {
      expect((await asUser(request(app)[method]('/admin/users/x/block'))).status).toBe(403);
    }
  });

  it('el rol es llegeix de MongoDB, no del token: un claim role=admin no dona permisos', async () => {
    const res = await asUser(request(app).get('/admin/qualsevol'), { role: 'admin' });
    expect(res.status).toBe(403);
  });

  it('un administrador passa el control (aquí 404 perquè la ruta no existeix)', async () => {
    user = { ...user, role: 'admin' };
    const res = await asUser(request(app).get('/admin/qualsevol'));
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Ruta no trobada' });
  });

  it('treure el rol té efecte a la petició següent, amb el mateix token', async () => {
    user = { ...user, role: 'admin' };
    expect((await asUser(request(app).get('/admin/qualsevol'))).status).toBe(404);
    user = { ...user, role: 'user' };
    expect((await asUser(request(app).get('/admin/qualsevol'))).status).toBe(403);
  });

  it('una sessió invàlida d\'un administrador és 401, no 403', async () => {
    user = { ...user, role: 'admin' };
    Session.exists.mockResolvedValue(null);
    expect((await asUser(request(app).get('/admin/qualsevol'))).status).toBe(401);
  });

  it('les rutes de fora de /admin no canvien per a un usuari normal', async () => {
    const res = await asUser(request(app).get('/users/me'));
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('user');
  });

  it('enviar un avís (POST /users/:id/warnings, #323) també exigeix ser administrador', async () => {
    const create = jest.spyOn(Warning, 'create').mockResolvedValue({ _id: ID });
    jest.spyOn(AccioModeracio, 'create').mockImplementation(async (data) => ({ _id: 'entrada', ...data }));
    jest.spyOn(User, 'exists').mockResolvedValue(true);
    const send = () => asUser(request(app).post(`/users/${ID}/warnings`).send({ text: 'Avís de prova' }));

    const denied = await send();
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ error: 'Cal ser administrador', code: 'ADMIN_REQUIRED' });
    expect(create).not.toHaveBeenCalled();

    user = { ...user, role: 'admin' };
    expect((await send()).status).toBe(201);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('#321 ningú no es pot donar el rol per l\'API', () => {
  it('el login retorna el rol de l\'usuari', async () => {
    user = { ...user, role: 'admin' };
    const res = await request(app).post('/auth/login').send({ email: user.email, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('admin');
  });

  it('el registre rebutja el camp role i no crea cap compte', async () => {
    const res = await request(app).post('/auth/register')
      .send({ email: 'nou@example.cat', password: PASSWORD, username: 'Nou_1', acceptedTermsVersion: 'test-v1', role: 'admin' });
    expect(res.status).toBe(400);
    expect(User.create).not.toHaveBeenCalled();
  });

  it('un registre normal crea el compte sense rol explícit (per defecte, user)', async () => {
    const res = await request(app).post('/auth/register')
      .send({ email: 'nou@example.cat', password: PASSWORD, username: 'Nou_1', acceptedTermsVersion: 'test-v1' });
    expect(res.status).toBe(201);
    expect(User.create.mock.calls[0][0]).not.toHaveProperty('role');
    expect(res.body.user.role).toBe('user');
  });

  it('PATCH /users/me rebutja el camp role', async () => {
    const res = await asUser(request(app).patch('/users/me').send({ username: 'Prova_42', role: 'admin' }));
    expect(res.status).toBe(400);
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('#321 script users:role', () => {
  it('normalitza el correu i accepta els dos rols', () => {
    expect(parseRoleArgs(['  Prova@Example.CAT ', 'admin'])).toEqual({ email: 'prova@example.cat', role: 'admin' });
    expect(parseRoleArgs(['prova@example.cat', 'user'])).toEqual({ email: 'prova@example.cat', role: 'user' });
  });

  it.each([
    [[]],
    [['prova@example.cat']],
    [['prova@example.cat', 'admin', 'extra']],
    [['prova@example.cat', 'superadmin']],
    [['no-es-un-correu', 'admin']],
  ])('rebutja els arguments %p', (args) => {
    expect(() => parseRoleArgs(args)).toThrow(expect.objectContaining({ status: 400 }));
  });

  // findOneAndUpdate returns the document from before the change.
  const previousRole = (doc) => jest.spyOn(User, 'findOneAndUpdate').mockReturnValue({ lean: async () => doc });

  it('desa el rol amb validació i diu si ha canviat', async () => {
    const update = previousRole({ role: 'user' });
    await expect(setUserRole({ email: 'prova@example.cat', role: 'admin' }))
      .resolves.toEqual({ email: 'prova@example.cat', role: 'admin', changed: true });
    expect(update).toHaveBeenCalledWith(
      { email: 'prova@example.cat' }, { $set: { role: 'admin' } }, { runValidators: true, projection: { role: 1 } },
    );
  });

  it.each([
    [{ role: 'admin' }, 'admin', false],
    [{}, 'user', false], // old account: it was already user
    [{}, 'admin', true],
  ])('amb el rol anterior %p, posar %p és un canvi: %p', async (doc, role, changed) => {
    previousRole(doc);
    await expect(setUserRole({ email: 'prova@example.cat', role })).resolves.toMatchObject({ changed });
  });

  it('falla si el correu no correspon a cap compte', async () => {
    previousRole(null);
    await expect(setUserRole({ email: 'cap@example.cat', role: 'admin' }))
      .rejects.toThrow('No hi ha cap compte amb el correu cap@example.cat');
  });

  it('sense MONGO_URI no es connecta', async () => {
    const database = { connect: jest.fn(), disconnect: jest.fn() };
    await expect(runRoleCommand(['prova@example.cat', 'admin'], { database, env: {} }))
      .rejects.toThrow('Falta MONGO_URI');
    expect(database.connect).not.toHaveBeenCalled();
  });

  it('es connecta, canvia el rol, ho diu i es desconnecta', async () => {
    previousRole({ role: 'user' });
    const database = { connect: jest.fn().mockResolvedValue(), disconnect: jest.fn().mockResolvedValue() };
    const output = jest.fn();
    await runRoleCommand(['prova@example.cat', 'admin'], { database, env: { MONGO_URI: 'mongodb://bd' }, output });
    expect(database.connect).toHaveBeenCalledWith('mongodb://bd', { serverSelectionTimeoutMS: 5000 });
    expect(output).toHaveBeenCalledWith('prova@example.cat ara té el rol admin');
    expect(database.disconnect).toHaveBeenCalled();
  });

  it('diu si el compte ja tenia el rol', async () => {
    previousRole({ role: 'admin' });
    const database = { connect: jest.fn().mockResolvedValue(), disconnect: jest.fn().mockResolvedValue() };
    const output = jest.fn();
    await runRoleCommand(['prova@example.cat', 'admin'], { database, env: { MONGO_URI: 'mongodb://bd' }, output });
    expect(output).toHaveBeenCalledWith('prova@example.cat ja tenia el rol admin');
  });

  it('es desconnecta encara que falli', async () => {
    previousRole(null);
    const database = { connect: jest.fn().mockResolvedValue(), disconnect: jest.fn().mockResolvedValue() };
    await expect(runRoleCommand(['cap@example.cat', 'admin'], { database, env: { MONGO_URI: 'mongodb://bd' } }))
      .rejects.toThrow();
    expect(database.disconnect).toHaveBeenCalled();
  });
});
