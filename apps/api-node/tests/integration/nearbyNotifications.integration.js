import { jest } from '@jest/globals';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../../src/app.js';
import { initializeUserIndexes } from '../../src/config/userIndexes.js';
import { initializeEventIndexes } from '../../src/config/eventIndexes.js';
import { authRateLimitStore } from '../../src/middlewares/authRateLimit.js';
import { LOCATION_MAX_AGE_MS } from '../../src/domain/nearbyEvents.js';
import { sendNearbyEvents } from '../../src/jobs/nearbyEvents.js';
import Event from '../../src/models/Event.js';
import Interaction from '../../src/models/Interaction.js';
import { NearbyDigest, NearbyEventNotice } from '../../src/models/NearbyNotification.js';
import Session from '../../src/models/Session.js';
import User from '../../src/models/User.js';

// #401: notification of new nearby events with real MongoDB: the location through the API, the geographic query with
// the 2dsphere index, the unique indexes (one notification per day, no repeated event), nearbyEvents and account
// deletion. The FCM delivery is a fake. Opt-in: npm run test:nearby:integration with TEST_MONGO_URI to a local
// ephemeral database.
const uri = process.env.TEST_MONGO_URI;
const target = uri ? new URL(uri) : null;
if (target?.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(target.hostname)
  || target.pathname !== '/caliu_nearby_integration_test' || target.username || target.password || target.search) {
  throw new Error('Cal TEST_MONGO_URI=mongodb://127.0.0.1:<port>/caliu_nearby_integration_test, sense credencials ni opcions');
}

const TERMS = 'nearby-test-v1';
const TEST_ENV = { JWT_SECRET: 'caliu-nearby-integration-test-secret-32b', JWT_TTL_SECONDS: '3600', TERMS_VERSION: TERMS };
const savedEnv = Object.fromEntries(Object.keys(TEST_ENV).map((name) => [name, process.env[name]]));
const PASSWORD = 'Contrasenya-test-42';
const DAY_MS = 24 * 60 * 60 * 1000;
// Plaça de Catalunya, and points about 2 km, 20 km and 40 km to the north (1 degree of latitude ≈ 111 km).
const BCN = { lat: 41.387, lng: 2.17 };
const north = (km) => ({ type: 'Point', coordinates: [BCN.lng, BCN.lat + km / 111.2] });
// 12:00 today in Barcelona: within the notification window.
const NOW = new Date(new Date().setUTCHours(11, 0, 0, 0));

let send;
const run = (now = NOW) => sendNearbyEvents(now, { send, pushEnabled: async () => true });
const sentTo = () => send.mock.calls.map(([[userId], payload]) => ({ userId, body: payload.body, data: payload.data }));

async function register(username) {
  const res = await request(app).post('/auth/register')
    .send({ username, email: `${username}@example.cat`, password: PASSWORD, acceptedTermsVersion: TERMS });
  return { id: res.body.user.id, token: res.body.token };
}
const as = (req, user) => req.set('Authorization', `Bearer ${user.token}`);
const locate = (user, position = BCN) => as(request(app).put('/users/me/location'), user).send(position).expect(204);
let code = 0;
const event = (title, location, extra = {}) => Event.create({
  code: `PROP-${(code += 1)}`, title, location,
  startDate: new Date(NOW.getTime() + DAY_MS), endDate: new Date(NOW.getTime() + DAY_MS + 7_200_000), ...extra,
});

// Pauses the task's next events query: `reached` resolves when the task gets there (with the
// location already read) and the query does not continue until `release()`.
function pauseEventQuery() {
  let reach;
  let release;
  const reached = new Promise((resolve) => { reach = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const find = Event.find.bind(Event);
  jest.spyOn(Event, 'find').mockImplementationOnce((...args) => {
    const query = find(...args);
    const lean = query.lean.bind(query);
    query.lean = (...options) => {
      reach();
      return gate.then(() => lean(...options));
    };
    return query;
  });
  return { reached, release };
}

beforeAll(async () => {
  Object.assign(process.env, TEST_ENV);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await initializeUserIndexes();
  await initializeEventIndexes();
  await Promise.all([Session, Interaction, NearbyDigest, NearbyEventNotice].map((model) => model.init()));
}, 20000);

beforeEach(async () => {
  authRateLimitStore.resetAll();
  send = jest.fn(async () => ({ sent: 1, failed: 0 }));
  await Promise.all([User, Session, Event, Interaction, NearbyDigest, NearbyEventNotice].map((model) => model.deleteMany({})));
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('#401 esdeveniments propers amb MongoDB real', () => {
  it('desa la ubicació arrodonida, no la mostra a l’API i l’esborra', async () => {
    const anna = await register('anna');
    await locate(anna, { lat: 41.387054, lng: 2.170047 });

    const stored = await User.findById(anna.id).select('+approxLocation').lean();
    expect(stored.approxLocation).toMatchObject({ lat: 41.39, lng: 2.17 });
    expect((await User.findById(anna.id).lean()).approxLocation).toBeUndefined(); // select: false
    const me = await as(request(app).get('/users/me'), anna).expect(200);
    expect(JSON.stringify(me.body)).not.toMatch(/approxLocation|41\.39/);

    await as(request(app).delete('/users/me/location'), anna).expect(204);
    expect((await User.findById(anna.id).select('+approxLocation').lean()).approxLocation).toBeUndefined();
  });

  it('avisa dels esdeveniments nous dins del radi de cada usuari, del primer en el temps al darrer', async () => {
    const [anna, bernat] = await Promise.all(['anna', 'bernat'].map(register));
    await locate(anna);
    await locate(bernat);
    await as(request(app).put('/users/me/preferences'), bernat).send({ preferences: [], proximitatKm: 30 }).expect(200);
    await event('Fira', north(2), { startDate: new Date(NOW.getTime() + 3 * DAY_MS), endDate: new Date(NOW.getTime() + 4 * DAY_MS) });
    const soon = await event('Concert', north(2));
    await event('Teatre a 20 km', north(20));
    await event('Massa lluny', north(40));
    await event('Sense ubicació');

    await expect(run()).resolves.toMatchObject({ users: 2, notified: 2, errors: 0 });

    expect(sentTo()).toEqual(expect.arrayContaining([
      // Default radius (10 km): only the 2 km ones, sorted by date.
      { userId: anna.id, body: '«Concert» i «Fira»', data: { type: 'nearby_event', eventId: String(soon._id) } },
      // proximitatKm = 30: also the 20 km one, which starts before the fair.
      { userId: bernat.id, body: '«Concert», «Teatre a 20 km» i «Fira»', data: { type: 'nearby_event', eventId: String(soon._id) } },
    ]));
    expect(await NearbyEventNotice.countDocuments({ userId: anna.id })).toBe(2);
  });

  it('no avisa dels esdeveniments vells, acabats, arxivats o que ja coneix', async () => {
    const anna = await register('anna');
    await locate(anna);
    const old = await event('Arribat fa dues setmanes', north(1));
    await Event.collection.updateOne({ _id: old._id }, { $set: { createdAt: new Date(NOW.getTime() - 14 * DAY_MS) } });
    await event('Acabat', north(1), { startDate: new Date(NOW.getTime() - 2 * DAY_MS), endDate: new Date(NOW.getTime() - DAY_MS) });
    await event('Arxivat', north(1), { archivedAt: NOW });
    const going = await event('Ja hi va', north(1));
    await Interaction.create({ userId: anna.id, eventId: going._id, type: 'going' });

    await expect(run()).resolves.toMatchObject({ notified: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(await NearbyDigest.countDocuments()).toBe(0);
  });

  it('com a molt un avís al dia i cap esdeveniment repetit; l’endemà avisa només dels nous', async () => {
    const anna = await register('anna');
    await locate(anna);
    await event('Concert', north(1));

    await run();
    await event('Fira', north(1));
    await run(new Date(NOW.getTime() + 2 * 3_600_000)); // two hours later, the same day
    expect(send).toHaveBeenCalledTimes(1);

    await run(new Date(NOW.getTime() + DAY_MS));
    expect(sentTo().map(({ body }) => body)).toEqual(['«Concert»', '«Fira»']);
    await run(new Date(NOW.getTime() + 2 * DAY_MS));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('dues execucions alhora només envien un avís', async () => {
    const anna = await register('anna');
    await locate(anna);
    await event('Concert', north(1));

    await Promise.all([run(), run(), run()]);

    expect(send).toHaveBeenCalledTimes(1);
    expect(await NearbyDigest.countDocuments({ userId: anna.id })).toBe(1);
  });

  it('si s’esborra la ubicació mentre es busquen els esdeveniments, no reserva ni envia res', async () => {
    const anna = await register('anna');
    await locate(anna);
    await event('Concert', north(1));
    const paused = pauseEventQuery();

    const running = run();
    await paused.reached;
    await as(request(app).delete('/users/me/location'), anna).expect(204);
    paused.release();

    await expect(running).resolves.toMatchObject({ notified: 0, errors: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(await NearbyDigest.countDocuments()).toBe(0);
    expect(await NearbyEventNotice.countDocuments()).toBe(0);
  });

  it('si la ubicació canvia mentre es busquen els esdeveniments, l’avís espera la propera execució', async () => {
    const anna = await register('anna');
    await locate(anna);
    await event('Concert', north(1));
    const paused = pauseEventQuery();

    const running = run();
    await paused.reached;
    await locate(anna, { lat: 41.5, lng: 2.17 }); // has moved about 12 km
    paused.release();
    await expect(running).resolves.toMatchObject({ notified: 0 });

    // The next run on the same day searches with the new location (the concert is no longer within the radius).
    await event('A prop de la nova ubicació', { type: 'Point', coordinates: [2.17, 41.5] });
    await run(new Date(NOW.getTime() + 3_600_000));
    expect(sentTo().map(({ body }) => body)).toEqual(['«A prop de la nova ubicació»']);
  });

  it('respecta nearbyEvents, la ubicació esborrada i la ubicació antiga', async () => {
    const [muted, removed, stale, active] = await Promise.all(['silenci', 'sense', 'antiga', 'activa'].map(register));
    for (const user of [muted, removed, stale, active]) await locate(user);
    await as(request(app).patch('/users/me/settings'), muted).send({ nearbyEvents: false }).expect(200);
    await as(request(app).delete('/users/me/location'), removed).expect(204);
    await User.updateOne({ _id: stale.id }, { $set: { 'approxLocation.updatedAt': new Date(NOW.getTime() - LOCATION_MAX_AGE_MS - DAY_MS) } });
    await event('Concert', north(1));

    await expect(run()).resolves.toMatchObject({ users: 1, notified: 1 });

    expect(sentTo().map(({ userId }) => userId)).toEqual([active.id]);
  });

  it('fora de la franja no avisa', async () => {
    const anna = await register('anna');
    await locate(anna);
    await event('Concert', north(1));

    const night = new Date(NOW);
    night.setUTCHours(2, 0, 0, 0);
    await expect(run(night)).resolves.toMatchObject({ outsideHours: true });
    expect(send).not.toHaveBeenCalled();
  });

  it('la baixa del compte esborra els seus avisos', async () => {
    const anna = await register('anna');
    await locate(anna);
    await event('Concert', north(1));
    await run();
    expect(await NearbyEventNotice.countDocuments({ userId: anna.id })).toBe(1);

    await as(request(app).delete('/users/me'), anna).send({ password: PASSWORD }).expect(204);

    expect(await NearbyEventNotice.countDocuments({ userId: anna.id })).toBe(0);
    expect(await NearbyDigest.countDocuments({ userId: anna.id })).toBe(0);
  });
});
