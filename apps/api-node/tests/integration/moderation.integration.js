import request from 'supertest';
import mongoose from 'mongoose';
import Session from '../../src/models/Session.js';
import DeviceToken from '../../src/models/DeviceToken.js';
import User from '../../src/models/User.js';
import AccioModeracio from '../../src/models/AccioModeracio.js';
import Warning from '../../src/models/Warning.js';
import { initializeUserIndexes } from '../../src/config/userIndexes.js';
import { authRateLimitStore } from '../../src/middlewares/authRateLimit.js';
import { setUserRole } from '../../src/scripts/setUserRole.js';
import app from '../../src/app.js';

// Moderació d'usuaris de punta a punta (HU #235): API real + MongoDB real, sense cap model simulat.
// #322: bloquejar i desbloquejar, amb invalidació de sessions.
// #324: registre de les accions (també els avisos de la #323) i permisos de tots els endpoints de moderació.

// Opt-in explícit i destí restringit: mai es reutilitza MONGO_URI ni es llegeix .env.
const uri = process.env.TEST_MONGO_URI;
if (!uri) throw new Error('Cal TEST_MONGO_URI amb una instància MongoDB efímera de test');
const destination = new URL(uri);
if (destination.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(destination.hostname)
  || destination.pathname !== '/caliu_moderation_integration_test' || destination.username || destination.password
  || destination.search) {
  throw new Error('TEST_MONGO_URI ha d’apuntar a localhost/caliu_moderation_integration_test sense credencials ni opcions');
}

process.env.TERMS_VERSION = 'test-v1'; // el registre exigeix acceptar els termes vigents (#296)
const originalSecret = process.env.JWT_SECRET;
const originalTtl = process.env.JWT_TTL_SECONDS;
const PASSWORD = 'Contrasenya-test-42';
const auth = (req, token) => req.auth(token, { type: 'bearer' });
const login = (email) => request(app).post('/auth/login').send({ email, password: PASSWORD });
const me = (token) => auth(request(app).get('/users/me'), token);

async function register(name) {
  const res = await request(app).post('/auth/register')
    .send({ email: `${name}@example.cat`, username: name, password: PASSWORD, acceptedTermsVersion: 'test-v1' });
  expect(res.status).toBe(201);
  return { id: res.body.user.id, email: `${name}@example.cat`, token: res.body.token };
}

async function registerAdmin(name) {
  const admin = await register(name);
  await setUserRole({ email: admin.email, role: 'admin' });
  return admin;
}

const block = (admin, id, reason = 'Insults reiterats al xat') => auth(
  request(app).post(`/admin/users/${id}/block`).send({ reason }), admin.token,
);
const unblock = (admin, id, reason = 'Ha demanat disculpes') => auth(
  request(app).post(`/admin/users/${id}/unblock`).send({ reason }), admin.token,
);

beforeAll(async () => {
  process.env.JWT_SECRET = 'caliu-integration-test-only-secret-32-bytes';
  process.env.JWT_TTL_SECONDS = '3600';
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  await initializeUserIndexes();
  await Session.init();
  await DeviceToken.init();
  await AccioModeracio.init();
  await Warning.init();
}, 15000);
beforeEach(async () => {
  authRateLimitStore.resetAll();
  await Promise.all([
    Session.deleteMany({}), User.deleteMany({}), DeviceToken.deleteMany({}), AccioModeracio.deleteMany({}),
    Warning.deleteMany({}),
  ]);
});
afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
  if (originalTtl === undefined) delete process.env.JWT_TTL_SECONDS;
  else process.env.JWT_TTL_SECONDS = originalTtl;
});

describe('#322 bloquejar i desbloquejar', () => {
  it('bloquejar tanca totes les sessions i impedeix entrar; desbloquejar ho torna a permetre', async () => {
    const admin = await registerAdmin('Admin_1');
    const user = await register('Usuari_1');
    const second = await login(user.email); // segona sessió (p. ex. web)
    await auth(request(app).put('/users/me/devices'), user.token)
      .send({ token: 'fcm-token-de-prova', platform: 'android' }).expect(204);
    expect(await Session.countDocuments({ userId: user.id })).toBe(2);

    const blocked = await block(admin, user.id, '  Insults reiterats al xat  ');
    expect(blocked.status).toBe(200);
    expect(blocked.body).toEqual({
      id: user.id, username: 'Usuari_1', role: 'user', blocked: true,
      block: { reason: 'Insults reiterats al xat', at: expect.any(String), by: admin.id },
    });

    const stored = await User.findById(user.id).lean();
    expect(stored.block).toEqual({ reason: 'Insults reiterats al xat', at: expect.any(Date), by: new mongoose.Types.ObjectId(admin.id) });
    expect(stored.sessionVersion).toBe(1);
    // Totes les sessions i dispositius del bloquejat desapareixen; les de l'administrador, no.
    expect(await Session.countDocuments({ userId: user.id })).toBe(0);
    expect(await DeviceToken.countDocuments({ userId: user.id })).toBe(0);
    expect(await Session.countDocuments({ userId: admin.id })).toBe(1);
    expect((await me(user.token)).status).toBe(401);
    expect((await me(second.body.token)).status).toBe(401);
    expect((await me(admin.token)).status).toBe(200);

    const denied = await login(user.email);
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ error: 'El compte està bloquejat', code: 'ACCOUNT_BLOCKED' });
    // També entrant amb el nom d'usuari en lloc del correu.
    const byUsername = await request(app).post('/auth/login').send({ identifier: 'usuari_1', password: PASSWORD });
    expect(byUsername.status).toBe(403);
    expect(byUsername.body.code).toBe('ACCOUNT_BLOCKED');
    expect(await Session.countDocuments({ userId: user.id })).toBe(0);
    expect((await block(admin, user.id)).status).toBe(409);

    const unblocked = await unblock(admin, user.id);
    expect(unblocked.status).toBe(200);
    expect(unblocked.body).toMatchObject({ blocked: false, block: null });
    expect(await User.findById(user.id).lean()).not.toHaveProperty('block');
    expect((await unblock(admin, user.id)).status).toBe(409);

    // Pot tornar a entrar, però les sessions d'abans del bloqueig no ressusciten.
    const back = await login(user.email);
    expect(back.status).toBe(200);
    expect((await me(back.body.token)).status).toBe(200);
    expect((await me(user.token)).status).toBe(401);
  });

  it('cap administrador es pot bloquejar, tampoc un mateix', async () => {
    const admin = await registerAdmin('Admin_1');
    const other = await registerAdmin('Admin_2');
    for (const target of [other, admin]) {
      const res = await block(admin, target.id);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('CANNOT_BLOCK_ADMIN');
    }
    expect(await User.countDocuments({ block: { $exists: true } })).toBe(0);
    expect((await me(other.token)).status).toBe(200);
  });

  it('dos administradors que bloquegen alhora: només un ho aconsegueix', async () => {
    const [first, second] = await Promise.all([registerAdmin('Admin_1'), registerAdmin('Admin_2')]);
    const user = await register('Usuari_1');
    const results = await Promise.all([block(first, user.id, 'Spam'), block(second, user.id, 'Insults')]);
    expect(results.map((res) => res.status).sort((a, b) => a - b)).toEqual([200, 409]);
    const stored = await User.findById(user.id).lean();
    expect(stored.sessionVersion).toBe(1);
    const winner = results.find((res) => res.status === 200);
    expect(stored.block.reason).toBe(winner.body.block.reason);
  });

  it('un compte antic sense el camp role es pot bloquejar i no és administrador', async () => {
    const admin = await registerAdmin('Admin_1');
    const user = await register('Antic_1');
    await User.collection.updateOne({ _id: new mongoose.Types.ObjectId(user.id) }, { $unset: { role: '' } });
    expect((await auth(request(app).post(`/admin/users/${admin.id}/block`).send({ reason: 'x' }), user.token)).status)
      .toBe(403);
    expect((await block(admin, user.id)).status).toBe(200);
  });

  it('un id que no existeix és 404 i un motiu buit és 400, sense canviar res', async () => {
    const admin = await registerAdmin('Admin_1');
    const user = await register('Usuari_1');
    expect((await block(admin, new mongoose.Types.ObjectId().toHexString())).status).toBe(404);
    expect((await block(admin, user.id, '   ')).status).toBe(400);
    expect((await me(user.token)).status).toBe(200);
  });
});

describe('#324 permisos dels endpoints d\'administrador', () => {
  // Totes les rutes de /admin, també una d'inexistent: el control és el mateix per a totes.
  const endpoints = (targetId) => [
    ['POST /admin/users/:id/block', (req) => req.post(`/admin/users/${targetId}/block`).send({ reason: 'Spam' })],
    ['POST /admin/users/:id/unblock', (req) => req.post(`/admin/users/${targetId}/unblock`).send({ reason: 'Spam' })],
    ['GET /admin/moderation-actions', (req) => req.get('/admin/moderation-actions')],
    ['POST /users/:id/warnings', (req) => req.post(`/users/${targetId}/warnings`).send({ text: 'Avís' })],
    ['GET /admin/no-existeix', (req) => req.get('/admin/no-existeix')],
  ];

  async function expectNothingChanged(target) {
    expect(await AccioModeracio.countDocuments()).toBe(0);
    expect(await Warning.countDocuments()).toBe(0);
    expect(await User.findById(target.id).lean()).not.toHaveProperty('block');
  }

  it('sense token: 401 a tots els endpoints', async () => {
    const target = await register('Usuari_1');
    for (const [name, call] of endpoints(target.id)) {
      const res = await call(request(app));
      expect({ name, status: res.status }).toEqual({ name, status: 401 });
    }
    await expectNothingChanged(target);
  });

  it('un usuari normal: 403 ADMIN_REQUIRED a tots, sense escriure res', async () => {
    const user = await register('Usuari_1');
    const target = await register('Usuari_2');
    for (const [name, call] of endpoints(target.id)) {
      const res = await auth(call(request(app)), user.token);
      expect({ name, status: res.status, body: res.body })
        .toEqual({ name, status: 403, body: { error: 'Cal ser administrador', code: 'ADMIN_REQUIRED' } });
    }
    await expectNothingChanged(target);
  });

  it('un administrador a qui es treu el rol: 403 a la petició següent, amb el mateix token', async () => {
    const admin = await registerAdmin('Admin_1');
    const target = await register('Usuari_1');
    expect((await auth(request(app).get('/admin/moderation-actions'), admin.token)).status).toBe(200);
    await setUserRole({ email: admin.email, role: 'user' });
    for (const [name, call] of endpoints(target.id)) {
      const res = await auth(call(request(app)), admin.token);
      expect({ name, status: res.status }).toEqual({ name, status: 403 });
    }
    await expectNothingChanged(target);
  });

  it('el token d\'un compte bloquejat: 401 a tots (ja no té sessió)', async () => {
    const admin = await registerAdmin('Admin_1');
    const user = await register('Usuari_1');
    await block(admin, user.id).expect(200);
    for (const [name, call] of endpoints(admin.id)) {
      const res = await auth(call(request(app)), user.token);
      expect({ name, status: res.status }).toEqual({ name, status: 401 });
    }
  });

  it('un administrador passa el control a tots', async () => {
    const admin = await registerAdmin('Admin_1');
    const target = await register('Usuari_1');
    const statuses = [];
    for (const [, call] of endpoints(target.id)) statuses.push((await auth(call(request(app)), admin.token)).status);
    expect(statuses).toEqual([200, 200, 200, 201, 404]);
  });
});

describe('#324 registre d\'accions de moderació', () => {
  const log = (admin, query = '') => auth(request(app).get(`/admin/moderation-actions${query}`), admin.token);

  it('cada bloqueig i desbloqueig queda desat amb qui, a qui, quan i el motiu', async () => {
    const admin = await registerAdmin('Admin_1');
    const user = await register('Usuari_1');
    const before = Date.now();
    await block(admin, user.id, '  Insults al xat  ').expect(200);
    await unblock(admin, user.id, 'Ha demanat disculpes').expect(200);

    const stored = await AccioModeracio.find().sort({ at: 1 }).lean();
    expect(stored).toEqual([
      expect.objectContaining({ action: 'block', reason: 'Insults al xat' }),
      expect.objectContaining({ action: 'unblock', reason: 'Ha demanat disculpes' }),
    ]);
    for (const entry of stored) {
      expect(String(entry.admin)).toBe(admin.id);
      expect(String(entry.user)).toBe(user.id);
      expect(entry.at.getTime()).toBeGreaterThanOrEqual(before);
    }
    expect(stored[0].at.getTime()).toBeLessThanOrEqual(stored[1].at.getTime());
  });

  it('el bloqueig i la seva entrada del registre tenen el mateix motiu, administrador i moment', async () => {
    const admin = await registerAdmin('Admin_1');
    const user = await register('Usuari_1');
    await block(admin, user.id).expect(200);
    const [entry] = await AccioModeracio.find().lean();
    const { block: stored } = await User.findById(user.id).lean();
    expect(stored).toEqual({ reason: entry.reason, at: entry.at, by: entry.admin });
  });

  it('les accions que no s\'apliquen no queden registrades', async () => {
    const admin = await registerAdmin('Admin_1');
    const other = await registerAdmin('Admin_2');
    const user = await register('Usuari_1');
    expect((await unblock(admin, user.id)).status).toBe(409); // no estava bloquejat
    expect((await block(admin, other.id)).status).toBe(409); // administrador
    expect((await block(admin, new mongoose.Types.ObjectId().toHexString())).status).toBe(404);
    expect((await block(admin, user.id, ' ')).status).toBe(400);
    await block(admin, user.id).expect(200);
    expect((await block(other, user.id)).status).toBe(409); // ja bloquejat
    expect(await AccioModeracio.countDocuments()).toBe(1);
  });

  it('dos bloquejos simultanis deixen una sola entrada, la del que ha guanyat', async () => {
    const [first, second] = await Promise.all([registerAdmin('Admin_1'), registerAdmin('Admin_2')]);
    const user = await register('Usuari_1');
    const results = await Promise.all([block(first, user.id, 'Spam'), block(second, user.id, 'Insults')]);
    const winner = results.find((res) => res.status === 200);
    const stored = await AccioModeracio.find().lean();
    expect(stored).toHaveLength(1);
    expect(stored[0].reason).toBe(winner.body.block.reason);
    expect(String(stored[0].admin)).toBe(winner.body.block.by);
  });

  it('els administradors el poden consultar, filtrat per usuari i acció, del més recent al més antic', async () => {
    const admin = await registerAdmin('Admin_1');
    const [anna, pau] = await Promise.all([register('Anna_1'), register('Pau_1')]);
    await block(admin, anna.id, 'Spam').expect(200);
    await block(admin, pau.id, 'Insults').expect(200);
    await unblock(admin, anna.id, 'Revisat').expect(200);

    const all = await log(admin);
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ page: 1, limit: 20, total: 3 });
    expect(all.body.items.map((item) => [item.action, item.user.username, item.reason])).toEqual([
      ['unblock', 'Anna_1', 'Revisat'], ['block', 'Pau_1', 'Insults'], ['block', 'Anna_1', 'Spam'],
    ]);
    expect(all.body.items[0].admin).toEqual({ id: admin.id, username: 'Admin_1' });
    expect(Object.keys(all.body.items[0].user)).toEqual(['id', 'username']); // mai el correu

    const annaOnly = await log(admin, `?userId=${anna.id}`);
    expect(annaOnly.body.items.map((item) => item.action)).toEqual(['unblock', 'block']);
    const blocks = await log(admin, '?action=block&limit=1&page=2');
    expect(blocks.body).toMatchObject({ page: 2, limit: 1, total: 2 });
    expect(blocks.body.items.map((item) => item.user.username)).toEqual(['Anna_1']);
    expect((await log(admin, '?userId=x')).status).toBe(400);
  });

  it('enviar un avís queda registrat amb el text com a motiu', async () => {
    const admin = await registerAdmin('Admin_1');
    const user = await register('Usuari_1');
    const sent = await auth(request(app).post(`/users/${user.id}/warnings`).send({ text: '  Respecta les normes  ' }), admin.token);
    expect(sent.status).toBe(201);
    expect(await Warning.countDocuments({ recipient: user.id })).toBe(1);

    const res = await log(admin, '?action=warning');
    expect(res.body.items).toEqual([expect.objectContaining({
      action: 'warning', reason: 'Respecta les normes',
      admin: { id: admin.id, username: 'Admin_1' }, user: { id: user.id, username: 'Usuari_1' },
    })]);
    // L'usuari continua veient l'avís com sempre (#323).
    expect((await auth(request(app).get('/users/me/warnings'), user.token)).body.items).toHaveLength(1);
  });

  it('el registre es conserva encara que l\'usuari ja no existeixi', async () => {
    const admin = await registerAdmin('Admin_1');
    const user = await register('Usuari_1');
    await block(admin, user.id).expect(200);
    await User.deleteOne({ _id: user.id });
    const res = await log(admin);
    expect(res.body.items).toEqual([expect.objectContaining({ user: { id: user.id, username: null } })]);
  });
});
