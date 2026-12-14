import { jest } from '@jest/globals';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../../src/app.js';
import { initializeUserIndexes } from '../../src/config/userIndexes.js';
import { initializeEventReminderIndexes } from '../../src/config/eventReminderIndexes.js';
import { localParts, localToUtc } from '../../src/domain/localTime.js';
import { sendDueReminders } from '../../src/jobs/eventReminders.js';
import { authRateLimitStore } from '../../src/middlewares/authRateLimit.js';
import Event from '../../src/models/Event.js';
import EventReminder from '../../src/models/EventReminder.js';
import Interaction from '../../src/models/Interaction.js';
import Session from '../../src/models/Session.js';
import User from '../../src/models/User.js';

// #404: recordatori «Hi aniré» del dia abans amb MongoDB real: la migració de l'índex (un recordatori de cada tipus
// per persona i acte), «Hi aniré» per l'API, l'hora de la marca, eventReminders i la no repetició per tipus.
// L'enviament a FCM és un fals. Opt-in: npm run test:reminders:integration amb TEST_MONGO_URI a una base efímera local.
const uri = process.env.TEST_MONGO_URI;
const target = uri ? new URL(uri) : null;
if (target?.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(target.hostname)
  || target.pathname !== '/caliu_reminders_integration_test' || target.username || target.password || target.search) {
  throw new Error('Cal TEST_MONGO_URI=mongodb://127.0.0.1:<port>/caliu_reminders_integration_test, sense credencials ni opcions');
}

const TERMS = 'reminders-test-v1';
const TEST_ENV = { JWT_SECRET: 'caliu-reminders-integration-test-secret-32', JWT_TTL_SECONDS: '3600', TERMS_VERSION: TERMS };
const savedEnv = Object.fromEntries(Object.keys(TEST_ENV).map((name) => [name, process.env[name]]));
const PASSWORD = 'Contrasenya-test-42';
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

// Un concert d'aquí a 10 dies a les 19:00 (hora de Barcelona): la vigília i el mateix dia, a les 18:10.
const day = localParts(new Date(Date.now() + 10 * DAY_MS));
const START = localToUtc(day.year, day.month, day.day);
const EVE_18H = localToUtc(day.year, day.month, day.day - 1, 18);
const EVE = new Date(EVE_18H.getTime() + 10 * MINUTE_MS);
const SAME_DAY = localToUtc(day.year, day.month, day.day, 18, 10);

let event;
let send;
const run = (now) => sendDueReminders(now, { send, pushEnabled: async () => true });
// Ordre estable per comparar llistes d'ids sense dependre de l'ordre d'enviament.
const sorted = (ids) => [...ids].sort((a, b) => a.localeCompare(b));
const sentTo = (type) => send.mock.calls.filter(([, payload]) => payload.data.type === type).flatMap(([ids]) => ids);

async function register(username) {
  const res = await request(app).post('/auth/register')
    .send({ username, email: `${username}@example.cat`, password: PASSWORD, acceptedTermsVersion: TERMS });
  return { id: res.body.user.id, token: res.body.token };
}
const as = (req, user) => req.set('Authorization', `Bearer ${user.token}`);
const going = (user) => as(request(app).put(`/events/${event._id}/going`), user).expect((res) => {
  if (![200, 201, 204].includes(res.status)) throw new Error(`PUT /going: ${res.status}`);
});

beforeAll(async () => {
  Object.assign(process.env, TEST_ENV);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await initializeUserIndexes();
  await Promise.all([Session.init(), Interaction.init()]);
}, 20000);

beforeEach(async () => {
  authRateLimitStore.resetAll();
  send = jest.fn(async (ids) => ({ sent: ids.length, failed: 0 }));
  await Promise.all([User, Session, Event, Interaction, EventReminder].map((model) => model.deleteMany({})));
  await initializeEventReminderIndexes();
  event = await Event.create({ code: 'REC-1', title: 'Concert', startDate: START, endDate: new Date(START.getTime() + DAY_MS - 1000), schedule: 'A les 19 h' });
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('#404 migració dels recordatoris enviats', () => {
  it('els registres antics passen a ser del mateix dia i l’índex antic deixa lloc al del dia abans', async () => {
    await EventReminder.collection.drop();
    const userId = new mongoose.Types.ObjectId();
    const eventId = new mongoose.Types.ObjectId();
    // Com abans del #404: sense `kind` i amb l'índex únic (userId, eventId).
    await EventReminder.collection.createIndex({ userId: 1, eventId: 1 }, { unique: true });
    await EventReminder.collection.insertOne({ userId, eventId, sentAt: new Date() });

    await initializeEventReminderIndexes();
    await initializeEventReminderIndexes(); // idempotent

    expect(await EventReminder.findOne({ userId }).lean()).toMatchObject({ kind: 'same_day' });
    const indexes = await EventReminder.collection.indexes();
    expect(indexes.map(({ name }) => name)).not.toContain('userId_1_eventId_1');
    expect(indexes.find(({ name }) => name === 'userId_1_eventId_1_kind_1')).toMatchObject({ unique: true });
    // Ara hi cap el del dia abans, però no un altre del mateix dia.
    await EventReminder.create({ userId, eventId, kind: 'day_before', sentAt: new Date() });
    await expect(EventReminder.create({ userId, eventId, kind: 'same_day', sentAt: new Date() }))
      .rejects.toMatchObject({ code: 11000 });
  });

  it('també funciona sense cap recordatori desat (base de dades nova)', async () => {
    await EventReminder.collection.drop();
    await expect(initializeEventReminderIndexes()).resolves.toBeUndefined();
    expect((await EventReminder.collection.indexes()).map(({ name }) => name)).toContain('userId_1_eventId_1_kind_1');
  });
});

describe('#404 recordatori del dia abans amb MongoDB real', () => {
  it('la vigília avisa qui hi va i, l’endemà, també rep el del mateix dia; cap dels dos es repeteix', async () => {
    const [anna, ben] = await Promise.all(['anna', 'ben'].map(register));
    await going(anna);
    await going(ben);

    await run(new Date(EVE_18H.getTime() - MINUTE_MS)); // 17:59: encara no
    await run(EVE);
    await run(new Date(EVE.getTime() + 5 * MINUTE_MS));
    expect(sorted(sentTo('event_reminder_day_before'))).toEqual(sorted([anna.id, ben.id]));
    expect(send).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ body: 'Demà: «Concert» a les 19:00.' }));

    await run(SAME_DAY);
    await run(new Date(SAME_DAY.getTime() + 5 * MINUTE_MS));
    expect(sorted(sentTo('event_reminder'))).toEqual(sorted([anna.id, ben.id]));
    expect(await EventReminder.countDocuments({ userId: anna.id })).toBe(2);
  });

  it('qui marca «Hi aniré» després de les 18:00 de la vigília només rep el del mateix dia', async () => {
    const late = await register('tard');
    await going(late);
    // La marca es fa a les 18:05 de la vigília.
    await Interaction.collection.updateOne({ userId: new mongoose.Types.ObjectId(late.id) },
      { $set: { createdAt: new Date(EVE_18H.getTime() + 5 * MINUTE_MS) } });

    await run(EVE);
    expect(send).not.toHaveBeenCalled();
    await run(SAME_DAY);
    expect(sentTo('event_reminder')).toEqual([late.id]);
  });

  it('respecta eventReminders i les alertes silenciades del preferit', async () => {
    const [off, muted, on] = await Promise.all(['sense', 'silenci', 'amb'].map(register));
    for (const user of [off, muted, on]) await going(user);
    await as(request(app).patch('/users/me/settings'), off).send({ eventReminders: false }).expect(200);
    await Interaction.create({ userId: muted.id, eventId: event._id, type: 'favorite', notificacionsActives: false });

    await run(EVE);

    expect(sentTo('event_reminder_day_before')).toEqual([on.id]);
  });
});
