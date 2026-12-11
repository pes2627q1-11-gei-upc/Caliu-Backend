import request from 'supertest';
import mongoose from 'mongoose';
import Session from '../../src/models/Session.js';
import User from '../../src/models/User.js';
import Event from '../../src/models/Event.js';
import AccioModeracio from '../../src/models/AccioModeracio.js';
import Warning from '../../src/models/Warning.js';
import SyncState from '../../src/models/SyncState.js';
import { initializeUserIndexes } from '../../src/config/userIndexes.js';
import { authRateLimitStore } from '../../src/middlewares/authRateLimit.js';
import { setUserRole } from '../../src/scripts/setUserRole.js';
import app from '../../src/app.js';

// Endpoints del panell d'administració de punta a punta (#335, HU #237): API real + MongoDB real, sense cap model
// simulat. Cobreix el llistat i la cerca d'usuaris (#332), l'historial de moderació (#333), el resum (#334) i els
// permisos de tots els endpoints que fa servir el panell, també els de moderació de la HU #235.

// Opt-in explícit i destí restringit: mai es reutilitza MONGO_URI ni es llegeix .env.
const uri = process.env.TEST_MONGO_URI;
if (!uri) throw new Error('Cal TEST_MONGO_URI amb una instància MongoDB efímera de test');
const destination = new URL(uri);
if (destination.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(destination.hostname)
  || destination.pathname !== '/caliu_admin_integration_test' || destination.username || destination.password
  || destination.search) {
  throw new Error('TEST_MONGO_URI ha d’apuntar a localhost/caliu_admin_integration_test sense credencials ni opcions');
}

process.env.TERMS_VERSION = 'test-v1'; // el registre exigeix acceptar els termes vigents (#296)
const originalSecret = process.env.JWT_SECRET;
const originalTtl = process.env.JWT_TTL_SECONDS;
const PASSWORD = 'Contrasenya-test-42';
const auth = (req, token) => req.auth(token, { type: 'bearer' });

async function register(name, email = `${name.toLowerCase()}@example.cat`) {
  const res = await request(app).post('/auth/register')
    .send({ email, username: name, password: PASSWORD, acceptedTermsVersion: 'test-v1' });
  expect(res.status).toBe(201);
  return { id: res.body.user.id, email, token: res.body.token };
}

async function registerAdmin(name) {
  const admin = await register(name);
  await setUserRole({ email: admin.email, role: 'admin' });
  return admin;
}

const get = (admin, path) => auth(request(app).get(path), admin.token);
const block = (admin, id, reason = 'Spam') => auth(request(app).post(`/admin/users/${id}/block`).send({ reason }), admin.token);
const unblock = (admin, id, reason = 'Revisat') => auth(request(app).post(`/admin/users/${id}/unblock`).send({ reason }), admin.token);
const warn = (admin, id, text = 'Respecta les normes') => auth(request(app).post(`/users/${id}/warnings`).send({ text }), admin.token);
const names = (res) => res.body.items.map((item) => item.username);

beforeAll(async () => {
  process.env.JWT_SECRET = 'caliu-integration-test-only-secret-32-bytes';
  process.env.JWT_TTL_SECONDS = '3600';
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  await initializeUserIndexes();
  await Promise.all([Session.init(), AccioModeracio.init(), Warning.init()]);
}, 15000);
beforeEach(async () => {
  authRateLimitStore.resetAll();
  await Promise.all([
    Session.deleteMany({}), User.deleteMany({}), AccioModeracio.deleteMany({}), Warning.deleteMany({}),
    Event.collection.deleteMany({}), SyncState.collection.deleteMany({}),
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

describe('#335 permisos de tots els endpoints del panell', () => {
  // Tots els endpoints que fa servir el panell (HU #237), també els de moderació (HU #235).
  const endpoints = (targetId) => [
    ['GET /admin/stats', (req) => req.get('/admin/stats')],
    ['GET /admin/users', (req) => req.get('/admin/users?q=a')],
    ['GET /admin/users/:id/moderation-actions', (req) => req.get(`/admin/users/${targetId}/moderation-actions`)],
    ['GET /admin/moderation-actions', (req) => req.get('/admin/moderation-actions')],
    ['POST /admin/users/:id/block', (req) => req.post(`/admin/users/${targetId}/block`).send({ reason: 'Spam' })],
    ['POST /admin/users/:id/unblock', (req) => req.post(`/admin/users/${targetId}/unblock`).send({ reason: 'Revisat' })],
    ['POST /users/:id/warnings', (req) => req.post(`/users/${targetId}/warnings`).send({ text: 'Avís' })],
  ];
  const statuses = async (targetId, token) => {
    const result = [];
    for (const [name, call] of endpoints(targetId)) {
      const req = call(request(app));
      result.push([name, (await (token ? auth(req, token) : req)).status]);
    }
    return result;
  };
  const all = (status) => endpoints('x').map(([name]) => [name, status]);

  it('sense sessió: 401 a tots', async () => {
    const target = await register('Anna_1');
    expect(await statuses(target.id)).toEqual(all(401));
  });

  it('un usuari normal: 403 a tots i cap canvi a la BD', async () => {
    const user = await register('Pau_1');
    const target = await register('Anna_1');
    expect(await statuses(target.id, user.token)).toEqual(all(403));
    expect(await AccioModeracio.countDocuments()).toBe(0);
    expect(await Warning.countDocuments()).toBe(0);
    expect(await User.findById(target.id).lean()).not.toHaveProperty('block');
  });

  it('un administrador pot fer servir tots els endpoints del panell', async () => {
    const admin = await registerAdmin('Admin_1');
    const target = await register('Anna_1');
    expect(await statuses(target.id, admin.token)).toEqual([
      ['GET /admin/stats', 200],
      ['GET /admin/users', 200],
      ['GET /admin/users/:id/moderation-actions', 200],
      ['GET /admin/moderation-actions', 200],
      ['POST /admin/users/:id/block', 200],
      ['POST /admin/users/:id/unblock', 200],
      ['POST /users/:id/warnings', 201],
    ]);
  });
});

describe('#335 llistat i cerca d\'usuaris (#332)', () => {
  it('cerca per nom o per correu, sense distingir majúscules, i mostra l\'estat de cadascun', async () => {
    const admin = await registerAdmin('Admin_1');
    const anna = await register('Anna_1', 'anna@example.cat');
    await register('Annabel_2', 'bel@correu.cat');
    await register('Pau_3', 'pau.annex@example.cat');
    await block(admin, anna.id).expect(200);

    const byName = await get(admin, '/admin/users?q=ANNA');
    expect(names(byName)).toEqual(['Annabel_2', 'Anna_1']); // dels més nous als més antics
    expect(byName.body.items.find((u) => u.username === 'Anna_1')).toMatchObject({
      email: 'anna@example.cat', status: 'blocked', block: { reason: 'Spam', by: admin.id },
    });
    expect(byName.body.items.find((u) => u.username === 'Annabel_2')).toMatchObject({ status: 'active', block: null });

    expect(names(await get(admin, '/admin/users?q=correu.cat'))).toEqual(['Annabel_2']);
    expect(names(await get(admin, '/admin/users?q=annex'))).toEqual(['Pau_3']); // també dins el correu
    expect(names(await get(admin, '/admin/users?q=.*'))).toEqual([]); // caràcters especials literals
  });

  it('filtra per estat i rol, i pagina amb el total', async () => {
    const admin = await registerAdmin('Admin_1');
    const users = [];
    for (const name of ['U_1', 'U_2', 'U_3', 'U_4']) users.push(await register(name));
    await block(admin, users[0].id).expect(200);
    await block(admin, users[2].id).expect(200);
    // Un compte antic sense el camp role compta com a usuari normal.
    await User.collection.updateOne({ _id: new mongoose.Types.ObjectId(users[3].id) }, { $unset: { role: '' } });

    expect(names(await get(admin, '/admin/users?status=blocked'))).toEqual(['U_3', 'U_1']);
    expect(names(await get(admin, '/admin/users?status=active&role=user'))).toEqual(['U_4', 'U_2']);
    expect(names(await get(admin, '/admin/users?role=admin'))).toEqual(['Admin_1']);

    const page = await get(admin, '/admin/users?limit=2&page=2');
    expect(page.body).toMatchObject({ page: 2, limit: 2, total: 5 });
    expect(names(page)).toEqual(['U_2', 'U_1']);
  });

  it('mai no exposa credencials ni camps interns', async () => {
    const admin = await registerAdmin('Admin_1');
    const res = await get(admin, '/admin/users');
    for (const item of res.body.items) {
      expect(Object.keys(item).sort((a, b) => a.localeCompare(b))).toEqual(['block', 'createdAt', 'email', 'id', 'role', 'status', 'username']);
    }
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|sessionVersion|\$2[aby]\$/);
  });
});

describe('#335 historial de moderació (#333)', () => {
  it('la fitxa d\'un usuari: estat actual i totes les accions, també els avisos', async () => {
    const admin = await registerAdmin('Admin_1');
    const anna = await register('Anna_1');
    await warn(admin, anna.id).expect(201);
    await block(admin, anna.id, 'Insults').expect(200);
    await unblock(admin, anna.id).expect(200);

    const res = await get(admin, `/admin/users/${anna.id}/moderation-actions`);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: anna.id, username: 'Anna_1', status: 'active' });
    expect(res.body.items.map((item) => [item.action, item.reason])).toEqual([
      ['unblock', 'Revisat'], ['block', 'Insults'], ['warning', 'Respecta les normes'],
    ]);
    expect(res.body.items[0].admin).toEqual({ id: admin.id, username: 'Admin_1' });
  });

  it('filtra l\'historial general per administrador i per dates', async () => {
    const [first, second] = [await registerAdmin('Admin_1'), await registerAdmin('Admin_2')];
    const [anna, pau] = [await register('Anna_1'), await register('Pau_1')];
    await block(first, anna.id).expect(200);
    await block(second, pau.id).expect(200);
    // Una acció antiga, desada directament amb la data d'ahir.
    await AccioModeracio.create({
      action: 'warning', admin: first.id, user: pau.id, reason: 'Avís antic', at: new Date('2026-01-15T10:00:00Z'),
    });

    const byAdmin = await get(first, `/admin/moderation-actions?adminId=${second.id}`);
    expect(byAdmin.body.items.map((item) => item.user.username)).toEqual(['Pau_1']);

    const january = await get(first, '/admin/moderation-actions?from=2026-01-01&to=2026-01-15');
    expect(january.body.items.map((item) => item.reason)).toEqual(['Avís antic']); // `to` inclou tot el dia
    const since = await get(first, '/admin/moderation-actions?from=2026-02-01');
    expect(since.body.total).toBe(2);
    expect((await get(first, '/admin/moderation-actions?from=2026-02-01&to=2026-01-01')).status).toBe(400);
  });

  it('l\'historial d\'un compte esborrat es conserva, amb `user` null', async () => {
    const admin = await registerAdmin('Admin_1');
    const anna = await register('Anna_1');
    await block(admin, anna.id).expect(200);
    await User.deleteOne({ _id: anna.id });
    const res = await get(admin, `/admin/users/${anna.id}/moderation-actions`);
    expect(res.status).toBe(200);
    expect(res.body.user).toBeNull();
    expect(res.body.total).toBe(1);
  });
});

describe('#335 resum del panell (#334)', () => {
  const syncState = (fields) => SyncState.collection.updateOne(
    { _id: 'daily_agenda_sync' }, { $set: fields }, { upsert: true }, // com ho desa el trigger d'Atlas
  );

  it('compta usuaris, administradors, bloquejats i esdeveniments del catàleg i arxivats', async () => {
    const admin = await registerAdmin('Admin_1');
    const anna = await register('Anna_1');
    await register('Pau_1');
    await block(admin, anna.id).expect(200);
    await Event.collection.insertMany([
      { code: 'a' }, { code: 'b', archivedAt: null }, { code: 'c', archivedAt: new Date() },
    ]);

    const res = await get(admin, '/admin/stats');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      users: { total: 3, admins: 1, blocked: 1 },
      events: { catalog: 2, archived: 1 },
      lastSync: null, // el trigger encara no s'ha executat
    });
  });

  it('data i resultat de l\'última sincronització, tal com els desa el trigger', async () => {
    const admin = await registerAdmin('Admin_1');
    await syncState({
      day: '2026-12-09', attempts: 1, status: 'retry_scheduled', lastAttemptAt: new Date('2026-12-09T04:00:00Z'),
      nextRetryAt: new Date('2026-12-09T04:30:00Z'), lastError: 'HTTP 503',
    });
    expect((await get(admin, '/admin/stats')).body.lastSync).toEqual({
      status: 'retry_scheduled', at: '2026-12-09T04:00:00.000Z', day: '2026-12-09', attempts: 1,
      nextRetryAt: '2026-12-09T04:30:00.000Z', error: 'HTTP 503', summary: null,
    });

    // Amb el registre de la ingesta (#280), també les xifres de l'execució, sense el detall dels errors.
    await syncState({
      attempts: 2, status: 'success', lastAttemptAt: new Date('2026-12-09T04:30:00Z'), nextRetryAt: null, lastError: null,
      ultimaExecucio: {
        inici: new Date('2026-12-09T04:30:00Z'), fi: new Date('2026-12-09T04:30:08Z'), durada_ms: 8000,
        peticions: 3, reintents: 0, llegits: 2500, inserits: 12, actualitzats: 2480, errors: 0, detall_errors: [],
      },
    });
    const { lastSync } = (await get(admin, '/admin/stats')).body;
    expect(lastSync).toMatchObject({ status: 'success', attempts: 2, error: null, nextRetryAt: null });
    expect(lastSync.summary).toEqual({
      start: '2026-12-09T04:30:00.000Z', end: '2026-12-09T04:30:08.000Z', durationMs: 8000,
      requests: 3, retries: 0, read: 2500, inserted: 12, updated: 2480, errors: 0,
    });
  });

  it('l\'API no escriu mai a l\'estat de la sincronització', async () => {
    const admin = await registerAdmin('Admin_1');
    await get(admin, '/admin/stats').expect(200);
    expect(await SyncState.collection.countDocuments()).toBe(0);
  });
});

describe('#335 flux del panell: buscar un usuari, avisar-lo, bloquejar-lo i veure-ho al resum', () => {
  it('cada pas es reflecteix al llistat, a la fitxa, a l\'historial i al resum', async () => {
    const admin = await registerAdmin('Admin_1');
    const anna = await register('Anna_1');

    const [found] = (await get(admin, '/admin/users?q=anna')).body.items;
    expect(found).toMatchObject({ id: anna.id, status: 'active' });

    await warn(admin, found.id).expect(201);
    await block(admin, found.id).expect(200);

    expect((await get(admin, '/admin/users?q=anna')).body.items[0].status).toBe('blocked');
    const card = await get(admin, `/admin/users/${found.id}/moderation-actions`);
    expect(card.body.user.status).toBe('blocked');
    expect(card.body.items.map((item) => item.action)).toEqual(['block', 'warning']);
    expect((await get(admin, '/admin/stats')).body.users).toEqual({ total: 2, admins: 1, blocked: 1 });
    // L'usuari bloquejat ja no pot entrar.
    const login = await request(app).post('/auth/login').send({ email: anna.email, password: PASSWORD });
    expect(login.status).toBe(403);
  });
});
