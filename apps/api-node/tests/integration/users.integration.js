import request from 'supertest';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { jest } from '@jest/globals';
import Session from '../../src/models/Session.js';
import { initializeUserIndexes, auditUsers } from '../../src/config/userIndexes.js';
import { authRateLimitStore } from '../../src/middlewares/authRateLimit.js';
import app from '../../src/app.js';
import User from '../../src/models/User.js';
import Event from '../../src/models/Event.js';
import Interaction from '../../src/models/Interaction.js';
import { archiveFinishedEvents } from '../../src/jobs/archiveEvents.js';

// Opt-in explícit i destí restringit: mai es reutilitza MONGO_URI ni es llegeix .env.
const uri = process.env.TEST_MONGO_URI;
if (!uri) throw new Error('Cal TEST_MONGO_URI amb una instància MongoDB efímera de test');
const destination = new URL(uri);
if (destination.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(destination.hostname)
  || destination.pathname !== '/caliu_users_integration_test' || destination.username || destination.password
  || destination.search) {
  throw new Error('TEST_MONGO_URI ha d’apuntar a localhost/caliu_users_integration_test sense credencials ni opcions');
}

const originalSecret = process.env.JWT_SECRET;
const originalTtl = process.env.JWT_TTL_SECONDS;
const PASSWORD = 'Contrasenya-test-42';
process.env.TERMS_VERSION = 'test-v1';
const register = (email, username = email.trim().split('@')[0]) => request(app).post('/auth/register').send({ acceptedTermsVersion: 'test-v1', username, email, password: PASSWORD });
const login = (email) => request(app).post('/auth/login').send({ email, password: PASSWORD });
const auth = (req, token) => req.auth(token, { type: 'bearer' });

beforeAll(async () => {
  process.env.JWT_SECRET = 'caliu-integration-test-only-secret-32-bytes';
  process.env.JWT_TTL_SECONDS = '3600';
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  await initializeUserIndexes();
  await Session.init();
  await Event.init();
}, 15000);
beforeEach(async () => {
  authRateLimitStore.resetAll();
  await Session.deleteMany({});
  await User.deleteMany({});
  await Event.deleteMany({});
});
afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
  if (originalTtl === undefined) delete process.env.JWT_TTL_SECONDS;
  else process.env.JWT_TTL_SECONDS = originalTtl;
});

it('desa només el hash amb salt i normalitza el correu a MongoDB', async () => {
  const res = await register('  PERSONA@EXAMPLE.CAT  ');
  expect(res.status).toBe(201);
  const stored = await User.findOne({ email: 'persona@example.cat' }).select('+passwordHash').lean();
  expect(stored.password).toBeUndefined();
  expect(await bcrypt.compare(PASSWORD, stored.passwordHash)).toBe(true);
  expect(stored.passwordHash).not.toBe(PASSWORD);
  expect(await Session.countDocuments({ userId: stored._id })).toBe(1);
  expect((await auth(request(app).get('/users/me'), res.body.token)).status).toBe(200);
  expect((await User.findById(stored._id).lean()).passwordHash).toBeUndefined();
  expect((await User.findById(stored._id).lean()).tokenVersion).toBeUndefined();
  // Un compte nou és 'user' (#321), també desat a MongoDB.
  expect(stored.role).toBe('user');
  expect(res.body.user).toEqual({
    id: String(stored._id), email: stored.email, username: 'PERSONA', preferences: [], role: 'user',
  });
});

it('l’índex únic rebutja correus equivalents en registres concurrents amb 409', async () => {
  const results = await Promise.all([register('DUPLICAT@example.cat', 'primer'), register('duplicat@EXAMPLE.CAT', 'segon')]);
  expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
  expect(await User.countDocuments()).toBe(1);
});

it('l’índex real garanteix unicitat de username case-insensitive també en cursa', async () => {
  const results = await Promise.all([register('primer@example.cat', 'Quim_42'), register('segon@example.cat', 'quim_42')]);
  expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
  expect(await User.countDocuments()).toBe(1);
  expect(await Session.countDocuments()).toBe(1);
  expect(results.find((res) => res.status === 409).body).toEqual({ error: 'El username ja està ocupat' });
});

it('la unicitat conserva Unicode NFC i grafia visible, diferencia accents i admet lletres astrals', async () => {
  const first = await register('primer@example.cat', '  Núria_42  ');
  expect(first.status).toBe(201);
  expect(first.body.user.username).toBe('Núria_42');
  expect((await register('segon@example.cat', 'NU\u0301RIA_42')).status).toBe(409);
  expect((await register('tercer@example.cat', 'Nuria_42')).status).toBe(201);
  const astral = await register('astral@example.cat', '\u{10400}'.repeat(20));
  expect(astral.status).toBe(201);
  expect((await register('astral2@example.cat', '\u{10428}'.repeat(20))).status).toBe(409);
});

it('els índexs de username i sessions existeixen amb unicitat i TTL reals', async () => {
  const userIndexes = await User.collection.indexes();
  const index = userIndexes.find((value) => value.name === 'username_unique_ci');
  expect(index.unique).toBe(true);
  expect(index.collation).toMatchObject({ locale: 'ca', strength: 2, normalization: true });
  expect(index.partialFilterExpression).toEqual({ username: { $type: 'string' } });
  const sessionIndexes = await Session.collection.indexes();
  expect(sessionIndexes.find((value) => value.key.jti === 1).unique).toBe(true);
  expect(sessionIndexes.find((value) => value.key.expiresAt === 1).expireAfterSeconds).toBe(0);
});

it('l’auditoria detecta duplicats antics abans de crear l’índex i no modifica dades', async () => {
  await User.collection.dropIndex('username_unique_ci');
  try {
    const { insertedIds } = await User.collection.insertMany([
      { email: 'legacy1@example.cat', username: 'Quim', preferences: [] },
      { email: 'legacy2@example.cat', username: 'QUIM', preferences: [] },
      { email: 'legacy3@example.cat', username: ' nom amb espais ', preferences: ['Cinema'] },
    ]);
    const before = await User.collection.find().toArray();
    const report = await auditUsers();
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.invalidUserIds).toContain(String(insertedIds[2]));
    expect(report.nonCanonicalPreferencesIds).toContain(String(insertedIds[2]));
    await expect(initializeUserIndexes()).rejects.toMatchObject({ name: 'UserMigrationRequired' });
    expect(await User.collection.find().toArray()).toEqual(before);
    expect((await User.collection.indexes()).some((index) => index.name === 'username_unique_ci')).toBe(false);
  } finally {
    await User.deleteMany({});
    await initializeUserIndexes();
  }
});

it('els comptes antics amb username nul es conserven i poden regularitzar-se amb PATCH', async () => {
  const passwordHash = await bcrypt.hash(PASSWORD, 12);
  await User.collection.insertMany([
    { email: 'legacy1@example.cat', username: null, passwordHash, preferences: [] },
    { email: 'legacy2@example.cat', passwordHash, preferences: [] },
  ]);
  const report = await initializeUserIndexes();
  expect(report.legacyUsernameIds).toHaveLength(2);
  const session = await login('legacy1@example.cat');
  expect(session.status).toBe(200);
  expect(session.body.user.username).toBeNull();
  for (const email of ['legacy1@example.cat', 'legacy2@example.cat']) {
    for (const field of ['email', 'identifier']) {
      const res = await request(app).post('/auth/login').send({ [field]: email, password: PASSWORD });
      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({ email, username: null });
    }
  }
  const missingUsername = await request(app).post('/auth/login').send({ identifier: 'legacy2', password: PASSWORD });
  expect(missingUsername.status).toBe(401);
  expect(missingUsername.body).toEqual({ error: 'Credencials incorrectes' });
  const updated = await auth(request(app).patch('/users/me').send({ username: 'Regularitzat' }), session.body.token);
  expect(updated.status).toBe(200);
  expect(updated.body.user).toBeUndefined();
  expect(updated.body.username).toBe('Regularitzat');
  expect((await register('nou@example.cat', 'regularitzat')).status).toBe(409);
  expect(await User.countDocuments()).toBe(2);
});

it('una fallada en crear la sessió del registre no deixa cap compte parcial', async () => {
  const spy = jest.spyOn(Session, 'create').mockRejectedValue(new Error('synthetic persistence failure'));
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const res = await register('parcial@example.cat');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Error intern del servidor' });
    expect(await User.countDocuments()).toBe(0);
    expect(await Session.countDocuments()).toBe(0);
  } finally { spy.mockRestore(); log.mockRestore(); }
});

it('rebutja sessió absent, d’un altre usuari, expirada a Mongo i JWT antic sense jti', async () => {
  const first = await register('primer@example.cat');
  const second = await register('segon@example.cat');
  const firstPayload = jwt.decode(first.body.token);
  const secondPayload = jwt.decode(second.body.token);
  const sign = (payload) => jwt.sign(payload, process.env.JWT_SECRET, { algorithm: 'HS256' });
  const absent = sign({ ...firstPayload, jti: 'f'.repeat(64) });
  const other = sign({ ...firstPayload, jti: secondPayload.jti });
  const { jti, ...legacy } = firstPayload;
  const old = sign({ ...legacy, tokenVersion: 0 });
  for (const token of [absent, other, old]) {
    expect((await auth(request(app).get('/users/me'), token)).status).toBe(401);
  }
  // El JWT segueix vigent; el middleware ha de comprovar expiresAt a Mongo.
  await Session.updateOne({ jti }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  expect((await auth(request(app).get('/users/me'), first.body.token)).status).toBe(401);
  expect((await auth(request(app).get('/users/me'), second.body.token)).status).toBe(200);
});

it('login comprova la contrasenya desada i no revela si el compte existeix', async () => {
  await register('persona@example.cat');
  expect((await login('PERSONA@EXAMPLE.CAT')).status).toBe(200);
  const wrong = await request(app).post('/auth/login').send({ email: 'persona@example.cat', password: 'password-equivocat' });
  const missing = await login('inexistent@example.cat');
  expect(wrong.status).toBe(401);
  expect(missing.status).toBe(401);
  expect(wrong.body).toEqual(missing.body);
});

it('login accepta email antic, identifier amb correu i username amb la col·lació real', async () => {
  const registered = await register('persona@example.cat', 'Núria_42');
  expect(registered.status).toBe(201);
  const identities = [
    { email: '  PERSONA@EXAMPLE.CAT  ' },
    { identifier: '  PERSONA@EXAMPLE.CAT  ' },
    { identifier: 'NÚRIA_42' },
    { identifier: 'núria_42' },
    { identifier: '  NU\u0301RIA_42  ' },
  ];
  for (const identity of identities) {
    const res = await request(app).post('/auth/login').send({ ...identity, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual(registered.body.user);
    expect((await auth(request(app).get('/users/me'), res.body.token)).status).toBe(200);
  }
  expect(await Session.countDocuments({ userId: registered.body.user.id })).toBe(1 + identities.length);
});

it('login amb username retorna el mateix 401 per nom inexistent, accent diferent o password erroni', async () => {
  const registered = await register('persona@example.cat', 'Núria_42');
  expect(registered.status).toBe(201);
  for (const credentials of [
    { identifier: 'inexistent', password: PASSWORD },
    { identifier: 'Nuria_42', password: PASSWORD },
    { identifier: 'núria_42', password: 'password-equivocat' },
  ]) {
    const res = await request(app).post('/auth/login').send(credentials);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Credencials incorrectes' });
  }
  expect(await Session.countDocuments({ userId: registered.body.user.id })).toBe(1);
});

it('login rebutja tots dos camps o cap camp sense crear sessions a MongoDB', async () => {
  const registered = await register('persona@example.cat');
  expect(registered.status).toBe(201);
  for (const identity of [{ email: 'persona@example.cat', identifier: 'persona' }, {}]) {
    const res = await request(app).post('/auth/login').send({ ...identity, password: PASSWORD });
    expect(res.status).toBe(400);
  }
  expect(await Session.countDocuments({ userId: registered.body.user.id })).toBe(1);
});

it('persisteix el perfil propi, rebutja mass assignment i conserva l’altre usuari', async () => {
  await register('persona@example.cat');
  const other = await register('altra@example.cat');
  const { body: { token } } = await login('persona@example.cat');
  const changed = await auth(request(app).patch('/users/me').send({ username: 'Núria_42' }), token);
  expect(changed.status).toBe(200);
  expect((await auth(request(app).get('/users/me'), token)).body.username).toBe('Núria_42');
  expect((await User.findOne({ email: 'persona@example.cat' })).username).toBe('Núria_42');
  expect((await User.findById(other.body.user.id)).username).toBe('altra');
  const conflict = await auth(request(app).patch('/users/me').send({ username: 'ALTRA' }), token);
  expect(conflict.status).toBe(409);
  expect((await auth(request(app).get('/users/me'), token)).body.username).toBe('Núria_42');
  const attack = await auth(request(app).patch('/users/me').send({ username: 'atac', _id: other.body.user.id, tokenVersion: 12 }), token);
  expect(attack.status).toBe(400);
  expect((await auth(request(app).get('/users/me'), token)).body.username).toBe('Núria_42');
});

it('desa, substitueix i buida preferències sense afectar altres usuaris', async () => {
  await register('persona@example.cat');
  await register('altra@example.cat');
  const { body: { token } } = await login('persona@example.cat');
  const set = (preferences) => auth(request(app).put('/users/me/preferences').send({ preferences }), token);
  expect((await set([' Música ', 'música', 'Teatre'])).body).toEqual({ tags: [], preferences: ['Música', 'Teatre'], proximitatKm: null });
  expect((await User.findOne({ email: 'persona@example.cat' })).preferences).toEqual(['Música', 'Teatre']);
  expect((await set(['Cinema'])).status).toBe(400);
  expect((await User.findOne({ email: 'persona@example.cat' })).preferences).toEqual(['Música', 'Teatre']);
  expect((await set(['Arts'])).body).toEqual({ tags: [], preferences: ['Arts'], proximitatKm: null });
  expect((await set([])).status).toBe(200);
  expect((await User.findOne({ email: 'persona@example.cat' })).preferences).toEqual([]);
  expect((await User.findOne({ email: 'altra@example.cat' })).preferences).toEqual([]);
  expect((await auth(request(app).get('/users/me/preferences'), token)).body).toEqual({ tags: [], preferences: [], proximitatKm: null });
});

it('logout invalida només A, conserva B i un altre usuari i admet un nou login', async () => {
  const registered = await register('persona@example.cat');
  const otherRegistration = await register('altra@example.cat');
  const first = registered.body.token;
  const second = (await login('persona@example.cat')).body.token;
  const other = otherRegistration.body.token;
  expect(await Session.countDocuments({ userId: registered.body.user.id })).toBe(2);
  await auth(request(app).patch('/users/me').send({ username: 'Núria' }), first);
  await auth(request(app).put('/users/me/preferences').send({ preferences: ['Teatre'] }), first);
  expect((await auth(request(app).post('/auth/logout'), first)).status).toBe(204);
  for (const value of [first]) {
    expect((await auth(request(app).get('/users/me'), value)).status).toBe(401);
    expect((await auth(request(app).post('/auth/logout'), value)).status).toBe(401);
  }
  expect((await auth(request(app).get('/users/me'), other)).status).toBe(200);
  expect((await auth(request(app).get('/users/me'), second)).status).toBe(200);
  const fresh = (await login('persona@example.cat')).body.token;
  const profile = await auth(request(app).get('/users/me'), fresh);
  expect(profile.status).toBe(200);
  expect(profile.body).toMatchObject({ username: 'Núria', preferences: ['Teatre'] });
  expect((await auth(request(app).get('/users/me'), second)).status).toBe(200);
  expect(await Session.countDocuments({ userId: profile.body.id })).toBe(2);
});

it('un usuari eliminat ja no pot utilitzar el seu JWT encara que no hagi expirat', async () => {
  await register('persona@example.cat');
  const { body: { token } } = await login('persona@example.cat');
  await User.deleteOne({ email: 'persona@example.cat' });
  expect((await auth(request(app).get('/users/me'), token)).status).toBe(401);
});

it('els endpoints d’esdeveniments continuen públics amb persistència real', async () => {
  const event = await Event.create({ code: 'integration-only', title: 'Concert de prova', startDate: new Date('2099-10-21'), categories: ['Música'] });
  expect((await request(app).get('/events/categories')).status).toBe(200);
  const list = await request(app).get('/events');
  expect(list.status).toBe(200);
  expect(list.body.total).toBe(1);
  expect((await request(app).get(`/events/${event.id}`)).body.title).toBe('Concert de prova');
  expect((await request(app).get('/events/search?q=concert')).body.total).toBe(1);
});

// #355/#356: la cerca contra MongoDB real (el regex l'avalua Mongo, no JavaScript).
it('GET /users/search troba coincidències parcials amb la semàntica real de MongoDB', async () => {
  const me = await register('jo@example.cat', 'Anna');
  for (const [email, username] of [['a@example.cat', 'MariAnna'], ['b@example.cat', 'ANNALISA'],
    ['c@example.cat', 'pere.anna'], ['d@example.cat', 'Àngel'], ['e@example.cat', 'a.b'], ['f@example.cat', 'axb']]) {
    expect((await register(email, username)).status).toBe(201);
  }
  const search = (query) => auth(request(app).get('/users/search').query(query), me.body.token);

  const res = await search({ q: 'aNNa' });
  expect(res.status).toBe(200);
  expect(res.body.items.map((item) => item.username)).toEqual(['ANNALISA', 'MariAnna', 'pere.anna']);
  expect(res.body.total).toBe(3);
  expect(Object.keys(res.body.items[0])).toEqual(['id', 'username', 'avatarUrl']);

  // Majúscules amb accent: Mongo les iguala sense distingir majúscules, però no ignora l'accent.
  expect((await search({ q: 'àn' })).body.items.map((item) => item.username)).toEqual(['Àngel']);
  expect((await search({ q: 'ÀN' })).body.items.map((item) => item.username)).toEqual(['Àngel']);
  expect((await search({ q: 'ang' })).body.total).toBe(0);
  expect((await search({ q: 'a.b' })).body.items.map((item) => item.username)).toEqual(['a.b']);

  const page = await search({ q: 'anna', page: '2', limit: '2' });
  expect(page.body).toMatchObject({ page: 2, limit: 2, total: 3 });
  expect(page.body.items.map((item) => item.username)).toEqual(['pere.anna']);
});

it('l’auditoria informa dels usernames reservats sense bloquejar l’arrencada', async () => {
  const { insertedId } = await User.collection.insertOne({ email: 'legacy@example.cat', username: 'Search', preferences: [] });
  const report = await initializeUserIndexes();
  expect(report.reservedUsernameIds).toEqual([String(insertedId)]);
  expect(report.invalidUserIds).toEqual([]);
});

// #287: arxivament d'esdeveniments amb la semàntica real de MongoDB (null també coincideix amb el camp absent,
// updateMany amb timestamps: false, índexs geoespacials del mapa).
describe('#287 arxivament d’esdeveniments', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const place = { municipality: 'Barcelona', comarca: 'Barcelonès', location: { type: 'Point', coordinates: [2.1701, 41.387] } };
  const create = (code, startDays, endDays, extra = {}) => Event.create({
    code, title: `Concert ${code}`, categories: ['Música'], ...place,
    startDate: new Date(Date.now() + startDays * DAY), endDate: new Date(Date.now() + endDays * DAY), ...extra,
  });
  const titles = (res) => res.body.items.map((item) => item.title).sort((a, b) => a.localeCompare(b));

  it('arxiva els acabats un sol cop, sense tocar updatedAt, i desarxiva els allargats', async () => {
    const ended = await create('acabat', -3, -1);
    await create('actiu', -1, 2);
    const before = (await Event.findById(ended._id).lean()).updatedAt;

    const now = new Date();
    expect(await archiveFinishedEvents(now)).toEqual({ archived: 1, restored: 0 });
    expect(await archiveFinishedEvents(new Date())).toEqual({ archived: 0, restored: 0 });
    const archived = await Event.findById(ended._id).lean();
    expect(archived.archivedAt).toEqual(now);
    expect(archived.updatedAt).toEqual(before);
    expect(await Event.countDocuments({ archivedAt: { $exists: true } })).toBe(1);

    // El trigger d'Atlas allarga l'esdeveniment: la següent execució el desarxiva.
    await Event.collection.updateOne({ _id: ended._id }, { $set: { endDate: new Date(Date.now() + 5 * DAY) } });
    expect(await archiveFinishedEvents(new Date())).toEqual({ archived: 0, restored: 1 });
    expect((await Event.findById(ended._id).lean()).archivedAt).toBeUndefined();
  });

  it('el catàleg, la cerca i el mapa exclouen els arxivats; el detall i l’historial els conserven', async () => {
    await Event.init();
    const old = await create('arxivat', -3, -1);
    await create('actiu', 1, 2);
    await archiveFinishedEvents(new Date());
    // El trigger n'ha allargat un d'arxivat i la tasca diària encara no l'ha desarxivat: continua amagat.
    await create('allargat', -1, 3, { archivedAt: new Date(Date.now() - DAY / 2) });
    const from = new Date(Date.now() - 10 * DAY).toISOString();

    expect(titles(await request(app).get('/events').query({ from }))).toEqual(['Concert actiu']);
    expect(titles(await request(app).get('/events/search').query({ q: 'concert', from }))).toEqual(['Concert actiu']);
    expect(titles(await request(app).get('/events/nearby').query({ lat: 41.387, lng: 2.1701, radiusKm: 5, from })))
      .toEqual(['Concert actiu']);

    const detail = await request(app).get(`/events/${old._id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.archivedAt).toEqual(expect.any(String));

    const { body: { token, user } } = await register('arxiu@example.cat', 'arxiu287');
    await Interaction.create({ userId: user.id, eventId: old._id, type: 'attended' });
    const attended = await auth(request(app).get('/users/me/attended'), token);
    expect(attended.body.items.map((item) => item.title)).toEqual(['Concert arxivat']);
  });
});

it('separa la previsió del check-in i inclou els actes que se solapen amb el mes', async () => {
  const { token, user } = (await register('agenda@example.cat')).body;
  const event = await Event.create({ code: 'CAL', title: 'Mostra', startDate: '2099-11-29', endDate: '2099-12-03',
    images: ['https://example.test/mostra.jpg'] });
  const going = '/events/' + event._id + '/going';
  for (let i = 0; i < 2; i++) expect((await auth(request(app).put(going), token)).status).toBe(204);
  expect((await auth(request(app).get(going), token)).body.going).toBe(true);
  expect(await Interaction.countDocuments({ userId: user.id, type: 'attended' })).toBe(0);
  const withoutImage = await Event.create({ code: 'CAL-NO-IMAGE', title: 'Sense imatge', startDate: '2099-12-04' });
  await Interaction.create({ userId: user.id, eventId: withoutImage._id, type: 'favorite' });
  const calendar = () => auth(request(app).get('/users/me/calendar?from=2099-12-01&to=2100-01-01'), token);
  const response = await calendar();
  expect(response.status).toBe(200);
  const items = response.body.items;
  expect(items.map(x => x.title)).toEqual(['Mostra', 'Sense imatge']);
  expect(items.map(x => x.sources)).toEqual([['going'], ['favorite']]);
  expect(items[1].images).toEqual([]);
  expect(items[0].images).toEqual(['https://example.test/mostra.jpg']);
  await auth(request(app).delete(going), token);
  expect((await calendar()).body.items.map(x => x.title)).toEqual(['Sense imatge']);
  await Interaction.deleteOne({ userId: user.id, eventId: withoutImage._id, type: 'favorite' });
  expect((await calendar()).body.items).toEqual([]);
});

it('el calendari conserva les fonts de cada usuari, el filtre de dates i l’ordre per data i id', async () => {
  const { token, user } = (await register('fonts@example.cat')).body;
  const otherUserId = new mongoose.Types.ObjectId();
  const events = await Event.create([
    { code: 'CAL-FAVORITE', title: 'Preferit', startDate: '2099-12-04T10:00:00Z' },
    { code: 'CAL-GOING', title: 'Hi aniré', startDate: '2099-12-04T10:00:00Z' },
    { code: 'CAL-BOTH', title: 'Tots dos', startDate: '2099-11-29T10:00:00Z', endDate: '2099-11-30T23:00:00Z' },
    { code: 'CAL-BEFORE', title: 'Abans', startDate: '2099-11-29T10:00:00Z', endDate: '2099-11-30T22:59:59Z' },
    { code: 'CAL-AFTER', title: 'Després', startDate: '2099-12-31T23:00:00Z' },
    { code: 'CAL-ATTENDED', title: 'Assistit', startDate: '2099-12-06T10:00:00Z' },
    { code: 'CAL-OTHER', title: 'Aliè', startDate: '2099-12-07T10:00:00Z' },
  ]);
  const [favorite, going, both, before, after, attended, other] = events;
  await Interaction.create([
    { userId: user.id, eventId: going._id, type: 'going' },
    { userId: user.id, eventId: both._id, type: 'going' },
    { userId: user.id, eventId: both._id, type: 'favorite' },
    { userId: user.id, eventId: favorite._id, type: 'favorite' },
    { userId: user.id, eventId: before._id, type: 'favorite' },
    { userId: user.id, eventId: after._id, type: 'going' },
    { userId: user.id, eventId: attended._id, type: 'attended' },
    { userId: otherUserId, eventId: favorite._id, type: 'going' },
    { userId: otherUserId, eventId: other._id, type: 'favorite' },
  ]);
  const path = '/users/me/calendar?from=2099-12-01&to=2100-01-01';
  await request(app).get(path).expect(401);
  const { body } = await auth(request(app).get(path), token).expect(200);
  const tied = [favorite, going].sort((a, b) => String(a._id).localeCompare(String(b._id)));
  expect(body.items.map(item => item._id)).toEqual([both, ...tied].map(event => String(event._id)));
  const sources = Object.fromEntries(body.items.map(item => [item.title, item.sources]));
  expect(sources).toEqual({ Preferit: ['favorite'], 'Hi aniré': ['going'], 'Tots dos': ['favorite', 'going'] });
});

it('un check-in verificat compta només una vegada i activa el llindar per etiqueta', async () => {
  const { seedAchievements } = await import('../../src/domain/achievementCatalog.js');
  await seedAchievements();
  const { token } = (await register('museus@example.cat')).body;
  for (let i = 1; i <= 3; i++) {
    const event = await Event.create({ code: 'MUSEU' + i, title: 'Mostra', startDate: new Date(Date.now() - 60000),
      endDate: new Date(Date.now() + 60000), location: { type: 'Point', coordinates: [2, 41] }, tags: ['exposició'] });
    const check = () => auth(request(app).post('/events/' + event._id + '/check-in'), token).send({ lat: 41, lng: 2 });
    expect((await check()).status).toBe(201);
    expect((await check()).status).toBe(200);
    const result = await auth(request(app).get('/achievements'), token);
    expect(result.body.items.find(x => x.id === 'museums')).toMatchObject({ progress: i, unlocked: i === 3 });
  }
});

it('manté les preferències push independents i restringeix els avisos al destinatari', async () => {
  const a = (await register('admin@example.cat')).body;
  const b = (await register('lector@example.cat')).body;
  const settings = await auth(request(app).patch('/users/me/settings'), b.token).send({ language: 'es', chatMessages: false });
  expect(settings.body).toEqual({ language: 'es', chatMessages: false, nearbyEvents: true, eventReminders: true });
  const url = '/users/' + b.user.id + '/warnings';
  expect((await auth(request(app).post(url), b.token).send({ text: 'prova' })).status).toBe(403);
  await User.collection.updateOne({ _id: new mongoose.Types.ObjectId(a.user.id) }, { $set: { role: 'admin' } });
  const warning = await auth(request(app).post(url), a.token).send({ text: 'prova' });
  expect(warning.status).toBe(201);
  expect((await auth(request(app).get('/users/me/warnings'), b.token)).body.items).toHaveLength(1);
  const read = '/users/me/warnings/' + warning.body.id + '/read';
  expect((await auth(request(app).put(read), a.token)).status).toBe(404);
  expect((await auth(request(app).put(read), b.token)).status).toBe(204);
  expect((await auth(request(app).get('/users/me/warnings'), b.token)).body.items).toEqual([]);
});

it('envia el recordatori només als dispositius habilitats i respecta un canvi de preferència', async () => {
  const { sendDueReminders } = await import('../../src/jobs/eventReminders.js');
  const { sendPush } = await import('../../src/services/pushNotifications.js');
  const { default: DeviceToken } = await import('../../src/models/DeviceToken.js');
  const { default: EventReminder } = await import('../../src/models/EventReminder.js');
  const active = (await register('actiu@example.cat')).body;
  const muted = (await register('silenci@example.cat')).body;
  const now = new Date('2026-12-10T17:15:00Z');
  const event = await Event.create({ code: 'push-275', title: 'Concert', startDate: new Date('2026-12-10T18:00:00Z') });
  for (const account of [active, muted]) {
    const userId = account.user.id;
    await DeviceToken.create({ userId, token: userId, sessionJti: userId, platform: 'android', lastSeenAt: now });
    await Interaction.create({ userId, eventId: event._id, type: 'going' });
  }
  const messaging = { sendEachForMulticast: jest.fn(async () => ({
    successCount: 1, failureCount: 0, responses: [{ success: true }],
  })) };
  const run = () => sendDueReminders(now, {
    pushEnabled: async () => true,
    send: (ids, payload) => sendPush('eventReminders', ids, payload, { messaging }),
  });
  const setReminders = (value) => auth(request(app).patch('/users/me/settings'), muted.token)
    .send({ eventReminders: value }).expect(200);

  await setReminders(false);
  expect(await run()).toMatchObject({ reserved: 1, delivered: 1 });
  expect(messaging.sendEachForMulticast).toHaveBeenNthCalledWith(1, expect.objectContaining({ tokens: [active.user.id] }));
  expect(await EventReminder.exists({ userId: muted.user.id, eventId: event._id })).toBeNull();

  await setReminders(true);
  expect(await run()).toMatchObject({ reserved: 1, delivered: 1 });
  expect(messaging.sendEachForMulticast).toHaveBeenNthCalledWith(2, expect.objectContaining({ tokens: [muted.user.id] }));
  expect(await run()).toMatchObject({ reserved: 0, delivered: 0 });
  expect(messaging.sendEachForMulticast).toHaveBeenCalledTimes(2);
});

it('esborra les dades dependents i conserva les d’un altre compte', async () => {
  const { default: Follow } = await import('../../src/models/Follow.js');
  const { default: Warning } = await import('../../src/models/Warning.js');
  const { default: Chat } = await import('../../src/models/SessioXatbot.js');
  const { default: Message } = await import('../../src/models/MissatgeXatbot.js');
  const { default: Room } = await import('../../src/models/XatEsdeveniment.js');
  const { default: RoomMessage } = await import('../../src/models/MissatgeEsdeveniment.js');
  const { default: DeviceToken } = await import('../../src/models/DeviceToken.js');
  const { default: EventReminder } = await import('../../src/models/EventReminder.js');
  const { default: ShareLink } = await import('../../src/models/ShareLink.js');
  const { listEventMessages } = await import('../../src/services/eventMessages.js');
  const a = (await register('personaA@example.cat')).body;
  const b = (await register('personaB@example.cat')).body;
  const userId = a.user.id;
  const other = b.user.id;
  const eventId = new mongoose.Types.ObjectId();
  const link = await ShareLink.create({ code: 'AbCdEf1234', eventIds: [eventId], createdBy: userId });
  const otherLink = await ShareLink.create({ code: 'ZyXwVu6543', eventIds: [eventId], createdBy: other });
  const room = await Room.create({ eventId });
  const neighbor = await RoomMessage.create({ xatId: room._id, senderId: other, text: 'Es conserva' });
  const removedAt = new Date('2026-10-01T10:00:00Z');
  const removed = await RoomMessage.create({ xatId: room._id, senderId: userId, deletedAt: removedAt });
  const own = await RoomMessage.create({ xatId: room._id, senderId: userId, text: 'Soc aquí' });
  for (const id of [userId, other]) {
    await DeviceToken.create({ userId: id, token: id, platform: 'android', sessionJti: id, lastSeenAt: new Date() });
    await EventReminder.create({ userId: id, eventId, sentAt: new Date() });
  }
  await Interaction.create([{ userId, eventId, type: 'favorite' }, { userId: other, eventId, type: 'favorite' }]);
  await Follow.create([{ follower: userId, followed: other }, { follower: other, followed: userId }]);
  const chat = await Chat.create({ userId });
  await Message.create({ sessionId: chat._id, role: 'user', content: 'privat' });
  await Warning.create({ recipient: userId, sender: other, text: 'prova' });
  const sent = await Warning.create({ recipient: other, sender: userId, text: 'pendent' });
  expect((await auth(request(app).delete('/users/me'), a.token).send({ password: 'incorrecta' })).status).toBe(403);
  expect((await RoomMessage.findById(own._id)).text).toBe('Soc aquí');
  expect(await User.exists({ _id: userId })).toBeTruthy();
  expect((await auth(request(app).delete('/users/me'), a.token).send({ password: PASSWORD })).status).toBe(204);
  const deleted = await RoomMessage.findById(own._id).lean();
  expect(deleted.deletedAt).toBeInstanceOf(Date);
  expect(deleted.text).toBeUndefined();
  expect(await RoomMessage.countDocuments({ senderId: userId })).toBe(0);
  expect((await RoomMessage.findById(removed._id)).deletedAt).toEqual(removedAt);
  await (await RoomMessage.findById(own._id)).validate();
  const history = await listEventMessages(eventId, { limit: 5 });
  expect(history.items).toHaveLength(3);
  for (const item of history.items.slice(1)) {
    expect(item.sender).toEqual({ id: '000000000000000000000000', username: null, avatarUrl: null });
    expect(item.text).toBeNull();
  }
  const page = await listEventMessages(eventId, { limit: 5, before: removed._id });
  expect(page.items).toEqual([expect.objectContaining({ id: String(neighbor._id), text: 'Es conserva', deletedAt: null })]);
  for (const model of [DeviceToken, EventReminder]) {
    expect(await model.countDocuments({ userId })).toBe(0);
    expect(await model.countDocuments({ userId: other })).toBe(1);
  }
  expect(await ShareLink.findById(link._id).lean()).toMatchObject({ eventIds: [eventId] });
  expect((await ShareLink.findById(link._id).lean()).createdBy).toBeUndefined();
  expect(String((await ShareLink.findById(otherLink._id).lean()).createdBy)).toBe(other);
  const retained = await Warning.findById(sent._id).lean();
  expect(String(retained.recipient)).toBe(other);
  expect(retained.sender).toBeUndefined();
  await (await Warning.findById(sent._id)).validate();
  for (const [model, filter] of [[User, { _id: userId }], [Session, { userId }], [Interaction, { userId }],
    [Chat, { userId }], [Message, { sessionId: chat._id }], [Warning, { recipient: userId }],
    [Follow, { $or: [{ follower: userId }, { followed: userId }] }]]) {
    expect(await model.countDocuments(filter)).toBe(0);
  }
  expect(await Interaction.countDocuments({ userId: other })).toBe(1);
  expect((await auth(request(app).get('/users/me'), a.token)).status).toBe(401);
  expect((await auth(request(app).get('/users/me'), b.token)).status).toBe(200);
});

it('redacts both moderation roles on deletion without unblocking users or touching unrelated history', async () => {
  const { default: Log } = await import('../../src/models/AccioModeracio.js');
  const a = (await register('former@example.cat')).body;
  const b = (await register('remaining@example.cat')).body;
  const id = a.user.id;
  const other = b.user.id;
  const third = new mongoose.Types.ObjectId();
  const at = new Date('2026-11-02T10:00:00Z');
  const details = { at, reason: 'private text' };
  const [sent, received, unrelated] = await Log.create([
    { ...details, action: 'block', admin: id, user: other },
    { ...details, action: 'warning', admin: other, user: id },
    { ...details, action: 'unblock', admin: other, user: third },
  ]);
  await User.updateOne({ _id: other }, { $set: { block: { ...details, by: id } } });
  const remove = (password) => auth(request(app).delete('/users/me'), a.token).send({ password });
  expect((await remove('incorrecta')).status).toBe(403);
  expect((await Log.findById(sent._id)).reason).toBe(details.reason);
  expect((await remove(PASSWORD)).status).toBe(204);
  const marker = new mongoose.Types.ObjectId('000000000000000000000000');
  expect(await Log.countDocuments({ $or: [{ admin: id }, { user: id }] })).toBe(0);
  expect(await Log.findById(sent._id).lean()).toMatchObject({
    action: 'block', at, admin: marker, user: sent.user, reason: 'Motiu retirat',
  });
  expect(await Log.findById(received._id).lean()).toMatchObject({
    action: 'warning', at, admin: received.admin, user: marker, reason: 'Motiu retirat',
  });
  expect(await Log.findById(unrelated._id).lean()).toMatchObject(unrelated.toObject());
  expect((await User.findById(other).lean()).block).toMatchObject({ at, by: marker, reason: 'Motiu retirat' });
});

it('GET /events/{id}/check-in diu si l’usuari ja hi ha fet check-in, i només el seu', async () => {
  const anna = (await register('estat-checkin@example.cat')).body;
  const ben = (await register('altre-checkin@example.cat')).body;
  const event = await Event.create({ code: 'ESTAT-CHECKIN', title: 'Concert', startDate: new Date(Date.now() - 60000),
    endDate: new Date(Date.now() + 60000), location: { type: 'Point', coordinates: [2, 41] } });
  const path = '/events/' + event._id + '/check-in';
  const status = (token) => auth(request(app).get(path), token);

  expect((await status(anna.token)).body).toEqual({ eventId: String(event._id), checkedIn: false, checkedInAt: null });

  const done = await auth(request(app).post(path), anna.token).send({ lat: 41, lng: 2 });
  expect(done.status).toBe(201);

  expect((await status(anna.token)).body)
    .toEqual({ eventId: String(event._id), checkedIn: true, checkedInAt: done.body.checkedInAt });
  expect((await status(ben.token)).body.checkedIn).toBe(false);
  expect((await auth(request(app).get('/events/' + new mongoose.Types.ObjectId() + '/check-in'), anna.token)).status)
    .toBe(404);
});
