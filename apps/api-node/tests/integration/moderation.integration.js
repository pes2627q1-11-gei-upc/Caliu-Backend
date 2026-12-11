import request from 'supertest';
import mongoose from 'mongoose';
import Session from '../../src/models/Session.js';
import DeviceToken from '../../src/models/DeviceToken.js';
import User from '../../src/models/User.js';
import { initializeUserIndexes } from '../../src/config/userIndexes.js';
import { authRateLimitStore } from '../../src/middlewares/authRateLimit.js';
import { setUserRole } from '../../src/scripts/setUserRole.js';
import app from '../../src/app.js';

// Moderació d'usuaris de punta a punta (HU #235): API real + MongoDB real, sense cap model simulat.
// #322: bloquejar i desbloquejar, amb invalidació de sessions.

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
}, 15000);
beforeEach(async () => {
  authRateLimitStore.resetAll();
  await Promise.all([Session.deleteMany({}), User.deleteMany({}), DeviceToken.deleteMany({})]);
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
