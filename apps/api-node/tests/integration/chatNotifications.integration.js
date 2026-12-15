import { jest } from '@jest/globals';
import http from 'node:http';
import request from 'supertest';
import mongoose from 'mongoose';
import { WebSocket } from 'ws';

// #401: push notifications of chat messages with real MongoDB, end to end: sign-up, devices, «Hi aniré»,
// `chatMessages` preference, sending via REST and WebSocket, interval without repeated notifications and account
// deletion. Only Firebase is mocked: the fake stores what would be sent to FCM.
// Opt-in: npm run test:messages:integration with TEST_MONGO_URI pointing to a local ephemeral database.
const uri = process.env.TEST_MONGO_URI;
const target = uri ? new URL(uri) : null;
if (target?.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(target.hostname)
  || target.pathname !== '/caliu_messages_integration_test' || target.username || target.password || target.search) {
  throw new Error('Cal TEST_MONGO_URI=mongodb://127.0.0.1:<port>/caliu_messages_integration_test, sense credencials ni opcions');
}

const pushes = [];
const messaging = {
  sendEachForMulticast: jest.fn(async ({ tokens, notification, data }) => {
    pushes.push({ tokens: [...tokens].sort((a, b) => a.localeCompare(b)), notification, data });
    return { successCount: tokens.length, failureCount: 0, responses: tokens.map(() => ({ success: true })) };
  }),
};
jest.unstable_mockModule('../../src/integrations/firebase.js', () => ({
  FirebaseConfigError: class FirebaseConfigError extends Error {},
  parseServiceAccount: () => null,
  getFirebaseMessaging: async () => messaging,
  resetFirebaseMessaging: () => {},
}));

const { default: app } = await import('../../src/app.js');
const { initializeUserIndexes } = await import('../../src/config/userIndexes.js');
const { authRateLimitStore } = await import('../../src/middlewares/authRateLimit.js');
const { eventMessageRateLimiter } = await import('../../src/middlewares/chatRateLimit.js');
const { attachRealtimeServer } = await import('../../src/sockets/realtime.js');
const { CHAT_NOTIFICATION_COOLDOWN_MS } = await import('../../src/domain/chatNotification.js');
const { default: ChatNotification } = await import('../../src/models/ChatNotification.js');
const { default: DeviceToken } = await import('../../src/models/DeviceToken.js');
const { default: Event } = await import('../../src/models/Event.js');
const { default: Interaction } = await import('../../src/models/Interaction.js');
const { default: MissatgeEsdeveniment } = await import('../../src/models/MissatgeEsdeveniment.js');
const { default: Session } = await import('../../src/models/Session.js');
const { default: User } = await import('../../src/models/User.js');
const { default: XatEsdeveniment } = await import('../../src/models/XatEsdeveniment.js');

const TERMS = 'chat-notifications-test-v1'; // sign-up requires accepting the current version of the terms (#296)
const TEST_ENV = { JWT_SECRET: 'caliu-chat-notifications-test-secret-32b', JWT_TTL_SECONDS: '3600', TERMS_VERSION: TERMS };
const savedEnv = Object.fromEntries(Object.keys(TEST_ENV).map((name) => [name, process.env[name]]));
const HOUR_MS = 3600_000;
const PASSWORD = 'Contrasenya-test-42';
let server;
let realtime;
let port;
let event;

async function register(username) {
  const res = await request(app).post('/auth/register')
    .send({ username, email: `${username}@example.cat`, password: PASSWORD, acceptedTermsVersion: TERMS });
  const user = { username, id: res.body.user.id, token: res.body.token, device: `token-${username}` };
  // Each user has a phone registered to receive notifications (#270).
  await as(request(app).put('/users/me/devices'), user).send({ token: user.device, platform: 'android' }).expect(204);
  return user;
}
const as = (req, user) => req.set('Authorization', `Bearer ${user.token}`);
const going = (user, id = event._id) => as(request(app).put(`/events/${id}/going`), user);
const send = (user, text, id = event._id) => as(request(app).post(`/events/${id}/messages`), user).send({ text });
const settings = (user, body) => as(request(app).patch('/users/me/settings'), user).send(body);

// The notification is sent after responding: we wait for it to reach FCM (or for no more to arrive).
async function waitForPushes(count) {
  for (let i = 0; i < 40 && pushes.length < count; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  expect(pushes).toHaveLength(count);
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

async function connect(user) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Authorization: `Bearer ${user.token}` } });
  await new Promise((resolve, reject) => {
    ws.on('message', (data) => {
      if (JSON.parse(data.toString('utf8')).type === 'auth_ok') resolve();
    });
    ws.on('error', reject);
  });
  return ws;
}

beforeAll(async () => {
  Object.assign(process.env, TEST_ENV);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await initializeUserIndexes();
  await Promise.all([Session, Interaction, XatEsdeveniment, MissatgeEsdeveniment, DeviceToken, ChatNotification]
    .map((model) => model.init()));
  server = http.createServer(app);
  realtime = attachRealtimeServer(server);
  app.locals.realtime = realtime;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
}, 20000);

beforeEach(async () => {
  authRateLimitStore.resetAll();
  pushes.length = 0;
  messaging.sendEachForMulticast.mockClear();
  await Promise.all([User, Session, Event, Interaction, XatEsdeveniment, MissatgeEsdeveniment, DeviceToken, ChatNotification]
    .map((model) => model.deleteMany({})));
  // An event tomorrow: «Hi aniré» can still be marked on it.
  const startDate = new Date(Date.now() + 24 * HOUR_MS);
  event = await Event.create({ code: 'AVIS-1', title: 'Concert', startDate, endDate: new Date(startDate.getTime() + 2 * HOUR_MS) });
});

afterAll(async () => {
  delete app.locals.realtime;
  await realtime.close();
  await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('#401 avisos push dels missatges del xat amb MongoDB real', () => {
  it('avisa els altres membres, no l’autor, ni qui té chatMessages desactivat, ni qui no és a la sala', async () => {
    // Dani has a registered phone but has not marked «Hi aniré»: she is not a room member.
    const [anna, bernat, carla] = await Promise.all(['anna', 'bernat', 'carla', 'dani'].map(register));
    for (const user of [anna, bernat, carla]) await going(user).expect(204);
    await settings(bernat, { chatMessages: false }).expect(200);

    await send(anna, 'Ens trobem a l’entrada a les 20 h?').expect(201);

    await waitForPushes(1);
    expect(pushes[0]).toEqual({
      tokens: [carla.device],
      notification: { title: 'Concert', body: 'anna: Ens trobem a l’entrada a les 20 h?' },
      data: { type: 'event_chat', eventId: String(event._id) },
    });
  });

  it('no repeteix l’avís del mateix xat en pocs minuts, i passat l’interval torna a avisar', async () => {
    const [anna, carla] = await Promise.all(['anna', 'carla'].map(register));
    await going(anna).expect(204);
    await going(carla).expect(204);

    await send(anna, 'Primer').expect(201);
    await waitForPushes(1);
    await send(anna, 'Segon').expect(201);
    await send(anna, 'Tercer').expect(201);
    await settle();
    expect(pushes).toHaveLength(1);
    expect(await ChatNotification.countDocuments({ userId: carla.id })).toBe(1);

    // After the interval (without waiting for the MongoDB TTL), the next message notifies again.
    await ChatNotification.updateOne({ userId: carla.id }, { $set: { sentAt: new Date(Date.now() - CHAT_NOTIFICATION_COOLDOWN_MS - 1000) } });
    await send(anna, 'Quart').expect(201);
    await waitForPushes(2);
    expect(pushes[1].notification.body).toBe('anna: Quart');

    // The interval is per person: Carla getting notifications does not prevent Anna from getting one when Carla writes.
    await send(carla, 'Hi seré!').expect(201);
    await waitForPushes(3);
    expect(pushes[2].tokens).toEqual([anna.device]);
  });

  it('dos missatges alhora només envien un avís a cada persona', async () => {
    const [anna, bernat, carla] = await Promise.all(['anna', 'bernat', 'carla'].map(register));
    for (const user of [anna, bernat, carla]) await going(user).expect(204);

    await Promise.all([send(anna, 'Ara'), send(bernat, 'Jo també')]);
    await settle();

    // Carla gets one; Anna and Bernat, one from each other.
    const received = pushes.flatMap(({ tokens }) => tokens).sort((a, b) => a.localeCompare(b));
    expect(received).toEqual([anna.device, bernat.device, carla.device]);
  });

  it('també avisa dels missatges enviats pel WebSocket', async () => {
    const [anna, carla] = await Promise.all(['anna', 'carla'].map(register));
    await going(anna).expect(204);
    await going(carla).expect(204);
    const ws = await connect(carla);
    try {
      ws.send(JSON.stringify({ type: 'message', eventId: String(event._id), text: 'pel WebSocket' }));
      await waitForPushes(1);
      expect(pushes[0]).toMatchObject({ tokens: [anna.device], notification: { body: 'carla: pel WebSocket' } });
    } finally {
      ws.terminate();
      eventMessageRateLimiter.resetKey(carla.id);
    }
  });

  it('el títol va en l’idioma de qui el rep si l’esdeveniment en té la traducció vigent', async () => {
    const { textHash } = await import('../../src/domain/eventTranslation.js');
    await Event.updateOne({ _id: event._id }, {
      $set: { sourceLanguage: 'ca', 'translations.es.title': { text: 'Concierto', sourceHash: textHash('Concert') } },
    });
    const [anna, bernat] = await Promise.all(['anna', 'bernat'].map(register));
    await going(anna).expect(204);
    await going(bernat).expect(204);
    await settings(bernat, { language: 'es' }).expect(200);

    await send(anna, 'Hola!').expect(201);

    await waitForPushes(1);
    expect(pushes[0]).toMatchObject({ tokens: [bernat.device], notification: { title: 'Concierto', body: 'anna: Hola!' } });
  });

  it('la baixa del compte esborra els seus avisos recents', async () => {
    const [anna, carla] = await Promise.all(['anna', 'carla'].map(register));
    await going(anna).expect(204);
    await going(carla).expect(204);
    await send(anna, 'Hola').expect(201);
    await waitForPushes(1);
    expect(await ChatNotification.countDocuments({ userId: carla.id })).toBe(1);

    await as(request(app).delete('/users/me'), carla).send({ password: PASSWORD }).expect(204);

    expect(await ChatNotification.countDocuments({ userId: carla.id })).toBe(0);
  });
});
