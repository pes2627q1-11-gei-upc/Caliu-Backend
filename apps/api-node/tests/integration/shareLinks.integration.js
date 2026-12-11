import request from 'supertest';
import mongoose from 'mongoose';
import app from '../../src/app.js';
import { initializeUserIndexes } from '../../src/config/userIndexes.js';
import { authRateLimitStore } from '../../src/middlewares/authRateLimit.js';
import Event from '../../src/models/Event.js';
import Session from '../../src/models/Session.js';
import ShareLink from '../../src/models/ShareLink.js';
import User from '../../src/models/User.js';

// #343: enllaços compartits (#341, #342) amb MongoDB real, de punta a punta: registre, creació de l'enllaç,
// consulta pública, canvis dels esdeveniments i índex únic del codi.
// Opt-in: npm run test:share-links:integration amb TEST_MONGO_URI apuntant a una base de dades efímera local.
const uri = process.env.TEST_MONGO_URI;
const target = uri ? new URL(uri) : null;
if (target?.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(target.hostname)
  || target.pathname !== '/caliu_share_links_integration_test' || target.username || target.password || target.search) {
  throw new Error('Cal TEST_MONGO_URI=mongodb://127.0.0.1:<port>/caliu_share_links_integration_test, sense credencials ni opcions');
}

const TERMS = 'test-v1';
const savedEnv = Object.fromEntries(['JWT_SECRET', 'JWT_TTL_SECONDS', 'PUBLIC_SHARE_BASE_URL', 'TERMS_VERSION'].map((name) => [name, process.env[name]]));
const DAY = 24 * 3600_000;
let events;

async function register(username) {
  const res = await request(app).post('/auth/register')
    .send({ username, email: `${username}@example.cat`, password: 'Contrasenya-test-42', acceptedTermsVersion: TERMS }).expect(201);
  return { id: res.body.user.id, token: res.body.token };
}
const create = (user, eventIds) => request(app).post('/share-links').set('Authorization', `Bearer ${user.token}`).send({ eventIds });
const resolve = (code) => request(app).get(`/share-links/${code}`);
const ids = (...docs) => docs.map((doc) => String(doc._id));

beforeAll(async () => {
  process.env.JWT_SECRET = 'caliu-share-links-integration-secret-32b';
  process.env.JWT_TTL_SECONDS = '3600';
  process.env.PUBLIC_SHARE_BASE_URL = 'https://caliu.example';
  process.env.TERMS_VERSION = TERMS;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await initializeUserIndexes();
  await Promise.all([Session.init(), Event.init(), ShareLink.init()]);
}, 20000);

beforeEach(async () => {
  authRateLimitStore.resetAll();
  await Promise.all([User, Session, Event, ShareLink].map((model) => model.deleteMany({})));
  const tomorrow = Date.now() + DAY;
  events = await Event.create([
    { code: 'SL-1', title: 'Concert', startDate: new Date(tomorrow), endDate: new Date(tomorrow + 7200_000), municipality: 'Girona', address: 'Plaça del Vi', url: 'https://agenda.example/1', images: ['https://img.example/1.jpg'], email: 'org@example.cat', phone: '972000000' },
    { code: 'SL-2', title: 'Fira', startDate: new Date(Date.now() - 3 * DAY), endDate: new Date(Date.now() - DAY), municipality: 'Vic' },
    { code: 'SL-3', title: 'Teatre', startDate: new Date(tomorrow), municipality: 'Reus' },
  ]);
});

afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('#343 enllaços compartits amb MongoDB real', () => {
  it('crea l’enllaç, el desa amb el creador i el consulta públicament sense dades personals', async () => {
    const anna = await register('anna');
    const [concert, fira, teatre] = events;
    const created = await create(anna, ids(teatre, concert, fira));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ url: `https://caliu.example/s/${created.body.code}`, eventIds: ids(teatre, concert, fira) });

    const stored = await ShareLink.findOne({ code: created.body.code }).lean();
    expect(String(stored.createdBy)).toBe(anna.id);

    const res = await resolve(created.body.code);
    expect(res.status).toBe(200);
    expect(res.body.events.map(({ id, status }) => [id, status])).toEqual([
      [String(teatre._id), 'upcoming'], [String(concert._id), 'upcoming'], [String(fira._id), 'past'],
    ]);
    expect(res.body.events[1]).toEqual({
      id: String(concert._id), title: 'Concert', startDate: concert.startDate.toISOString(), endDate: concert.endDate.toISOString(),
      municipality: 'Girona', address: 'Plaça del Vi', officialUrl: 'https://agenda.example/1', imageUrl: 'https://img.example/1.jpg', status: 'upcoming',
    });
    const text = JSON.stringify(res.body.events); // el codi és aleatori: no es mira
    for (const leak of [anna.id, 'anna', 'example.cat', '972000000', 'createdBy']) expect(text).not.toContain(leak);
  });

  it('reflecteix els canvis posteriors: esborrat -> missing, acabat -> past', async () => {
    const anna = await register('anna');
    const [concert, , teatre] = events;
    const { body: { code } } = await create(anna, ids(concert, teatre));
    await Event.deleteOne({ _id: concert._id });
    await Event.updateOne({ _id: teatre._id }, { $set: { startDate: new Date(Date.now() - 2 * DAY), endDate: new Date(Date.now() - DAY) } });
    expect((await resolve(code)).body.events).toEqual([
      { id: String(concert._id), status: 'missing' },
      expect.objectContaining({ id: String(teatre._id), status: 'past' }),
    ]);
  });

  it('descarta els esdeveniments que no existeixen i respon 404 si no n’existeix cap', async () => {
    const anna = await register('anna');
    const ghost = String(new mongoose.Types.ObjectId());
    expect((await create(anna, [ghost, String(events[0]._id)])).body.eventIds).toEqual([String(events[0]._id)]);
    expect((await create(anna, [ghost])).status).toBe(404);
    expect(await ShareLink.countDocuments()).toBe(1);
  });

  it('l’índex únic impedeix dos enllaços amb el mateix codi', async () => {
    await ShareLink.create({ code: 'AAAAAAAAAA', eventIds: [events[0]._id] });
    await expect(ShareLink.create({ code: 'AAAAAAAAAA', eventIds: [events[1]._id] })).rejects.toMatchObject({ code: 11000 });
  });

  it('respon 404 a un codi que no existeix i 401 sense sessió', async () => {
    expect((await resolve('ZZZZZZZZZZ')).status).toBe(404);
    expect((await request(app).post('/share-links').send({ eventIds: [String(events[0]._id)] })).status).toBe(401);
  });

  it('esborrar el compte no invalida els enllaços que ha creat', async () => {
    const anna = await register('anna');
    const { body: { code } } = await create(anna, ids(events[0]));
    await User.deleteOne({ _id: anna.id });
    expect((await resolve(code)).status).toBe(200);
  });
});
