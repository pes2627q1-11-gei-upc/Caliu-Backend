import http from 'node:http';
import request from 'supertest';
import mongoose from 'mongoose';
import { WebSocket } from 'ws';
import app from '../../src/app.js';
import { initializeUserIndexes } from '../../src/config/userIndexes.js';
import { authRateLimitStore } from '../../src/middlewares/authRateLimit.js';
import { eventMessageRateLimiter } from '../../src/middlewares/chatRateLimit.js';
import { attachRealtimeServer } from '../../src/sockets/realtime.js';
import Event from '../../src/models/Event.js';
import Interaction from '../../src/models/Interaction.js';
import MissatgeEsdeveniment from '../../src/models/MissatgeEsdeveniment.js';
import Session from '../../src/models/Session.js';
import User from '../../src/models/User.js';
import XatEsdeveniment from '../../src/models/XatEsdeveniment.js';

// #258: tests d'API dels missatges del xat amb MongoDB real (permisos, validació i paginació), de punta a punta:
// registre, «Hi aniré» (PUT /going), accés a la sala, enviament per REST i WebSocket i historial.
// Opt-in: npm run test:messages:integration amb TEST_MONGO_URI apuntant a una base de dades efímera local.
const uri = process.env.TEST_MONGO_URI;
const target = uri ? new URL(uri) : null;
if (target?.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(target.hostname)
  || target.pathname !== '/caliu_messages_integration_test' || target.username || target.password || target.search) {
  throw new Error('Cal TEST_MONGO_URI=mongodb://127.0.0.1:<port>/caliu_messages_integration_test, sense credencials ni opcions');
}

const savedEnv = { secret: process.env.JWT_SECRET, ttl: process.env.JWT_TTL_SECONDS, terms: process.env.TERMS_VERSION };
const TERMS = 'messages-test-v1'; // el registre exigeix acceptar la versió vigent dels termes (#296)
const PASSWORD = 'Contrasenya-test-42';
let server;
let realtime;
let port;
let event;

async function register(username) {
  const res = await request(app).post('/auth/register')
    .send({ username, email: `${username}@example.cat`, password: PASSWORD, acceptedTermsVersion: TERMS });
  return { id: res.body.user.id, token: res.body.token };
}
const as = (req, user) => req.set('Authorization', `Bearer ${user.token}`);
const going = (user, method = 'put') => as(request(app)[method](`/events/${event._id}/going`), user);
const chat = (user, id = event._id) => as(request(app).get(`/events/${id}/chat`), user);
const send = (user, text, id = event._id) => as(request(app).post(`/events/${id}/messages`), user).send({ text });
const history = (user, query = {}) => as(request(app).get(`/events/${event._id}/messages`).query(query), user);

// Client WebSocket que guarda el que rep.
async function connect(user) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Authorization: `Bearer ${user.token}` } });
  ws.inbox = [];
  await new Promise((resolve, reject) => {
    ws.on('message', (data) => {
      const message = JSON.parse(data.toString('utf8'));
      if (message.type === 'auth_ok') resolve();
      else ws.inbox.push(message);
    });
    ws.on('error', reject);
  });
  return ws;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

beforeAll(async () => {
  process.env.JWT_SECRET = 'caliu-messages-integration-test-secret-32b';
  process.env.TERMS_VERSION = TERMS;
  process.env.JWT_TTL_SECONDS = '3600';
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await initializeUserIndexes();
  await Promise.all([Session.init(), Interaction.init(), XatEsdeveniment.init(), MissatgeEsdeveniment.init()]);
  server = http.createServer(app);
  realtime = attachRealtimeServer(server);
  app.locals.realtime = realtime;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
}, 20000);

beforeEach(async () => {
  authRateLimitStore.resetAll();
  await Promise.all([User, Session, Event, Interaction, XatEsdeveniment, MissatgeEsdeveniment].map((model) => model.deleteMany({})));
  const tomorrow = Date.now() + 24 * 3600_000;
  event = await Event.create({ code: 'XAT-1', title: 'Concert', startDate: new Date(tomorrow), endDate: new Date(tomorrow + 7200_000) });
});

afterAll(async () => {
  delete app.locals.realtime;
  await realtime?.close();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [name, value] of [['JWT_SECRET', savedEnv.secret], ['JWT_TTL_SECONDS', savedEnv.ttl], ['TERMS_VERSION', savedEnv.terms]]) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('#258 permisos amb MongoDB real', () => {
  it('només hi accedeix i hi escriu qui ha marcat «Hi aniré», i ho perd en desmarcar-ho', async () => {
    const anna = await register('anna');
    expect((await chat(anna)).status).toBe(403);
    expect((await send(anna, 'hola')).status).toBe(403);
    expect((await history(anna)).status).toBe(403);
    expect(await XatEsdeveniment.countDocuments()).toBe(0);

    expect((await going(anna)).status).toBe(204);
    expect((await chat(anna)).body).toMatchObject({ eventId: String(event._id), memberCount: 1 });
    expect((await send(anna, 'Hi anem junts?')).status).toBe(201);
    expect((await history(anna)).body.items.map((item) => item.text)).toEqual(['Hi anem junts?']);

    expect((await going(anna, 'delete')).status).toBe(204);
    expect((await chat(anna)).status).toBe(403);
    expect((await send(anna, 'encara hi soc?')).status).toBe(403);
    expect(await MissatgeEsdeveniment.countDocuments()).toBe(1);
  });

  it('el check-in també dona accés, i un preferit o «Hi aniré» a un altre acte no', async () => {
    const [david, carla, eric] = await Promise.all(['david', 'carla', 'eric'].map(register));
    const other = await Event.create({ code: 'XAT-2', title: 'Un altre', startDate: event.startDate, endDate: event.endDate });
    await Interaction.create([
      { userId: david.id, eventId: event._id, type: 'attended' },
      { userId: carla.id, eventId: event._id, type: 'favorite' },
      { userId: eric.id, eventId: other._id, type: 'going' },
    ]);
    expect((await send(david, 'Ja soc aquí')).status).toBe(201);
    expect((await send(carla, 'i jo?')).status).toBe(403);
    expect((await send(eric, 'i jo?')).status).toBe(403);
    expect((await chat(eric, other._id)).status).toBe(200);
  });

  it('una sessió tancada o d’un compte esborrat ja no hi pot accedir', async () => {
    const anna = await register('anna');
    await going(anna);
    expect((await as(request(app).post('/auth/logout'), anna)).status).toBe(204);
    expect((await send(anna, 'després del logout')).status).toBe(401);
    const bernat = await register('bernat');
    await going(bernat);
    await User.deleteOne({ _id: bernat.id });
    expect((await history(bernat)).status).toBe(401);
  });

  it('pel WebSocket, només els membres reben els missatges i només ells hi poden escriure', async () => {
    const [anna, bernat, carla] = await Promise.all(['anna', 'bernat', 'carla'].map(register));
    await going(anna);
    await going(bernat);
    const [bernatWs, carlaWs] = await Promise.all([connect(bernat), connect(carla)]);
    try {
      expect((await send(anna, 'per REST')).status).toBe(201);
      carlaWs.send(JSON.stringify({ type: 'message', eventId: String(event._id), text: 'm’hi colo' }));
      bernatWs.send(JSON.stringify({ type: 'message', eventId: String(event._id), text: 'pel WebSocket' }));
      await settle();
      expect(bernatWs.inbox.filter((m) => m.type === 'message').map((m) => m.message.text)).toEqual(['per REST', 'pel WebSocket']);
      expect(carlaWs.inbox).toEqual([expect.objectContaining({ type: 'error', code: 'NOT_A_MEMBER' })]);
      expect((await history(anna)).body.items.map((item) => item.text)).toEqual(['per REST', 'pel WebSocket']);
    } finally {
      bernatWs.terminate();
      carlaWs.terminate();
    }
  });
});

describe('#267 esborrat en temps real amb MongoDB real', () => {
  it('l’autor esborra el seu missatge, els membres connectats ho reben i l’historial el mostra esborrat', async () => {
    const [anna, bernat, carla] = await Promise.all(['anna', 'bernat', 'carla'].map(register));
    await going(anna);
    await going(bernat);
    const [bernatWs, carlaWs] = await Promise.all([connect(bernat), connect(carla)]);
    try {
      const { body: message } = await send(anna, 'me n’he equivocat');
      const remove = (user) => as(request(app).delete(`/events/${event._id}/messages/${message.id}`), user);
      expect((await remove(bernat)).status).toBe(403);
      expect((await remove(anna)).status).toBe(204);
      expect((await remove(anna)).status).toBe(204);
      await settle();
      const deletions = bernatWs.inbox.filter((m) => m.type === 'message_deleted');
      expect(deletions).toEqual([{ type: 'message_deleted', eventId: String(event._id), messageId: message.id, deletedAt: expect.any(String) }]);
      expect(carlaWs.inbox).toEqual([]);
      const stored = await MissatgeEsdeveniment.findById(message.id).lean();
      expect(stored.text).toBeUndefined();
      expect(stored.deletedAt.toISOString()).toBe(deletions[0].deletedAt);
      expect((await history(bernat)).body.items).toEqual([expect.objectContaining({ id: message.id, text: null, deletedAt: deletions[0].deletedAt })]);
    } finally {
      bernatWs.terminate();
      carlaWs.terminate();
    }
  });
});

describe('#258 validació i paginació amb MongoDB real', () => {
  let anna;
  beforeEach(async () => {
    anna = await register('anna');
    eventMessageRateLimiter.resetKey(anna.id);
    await going(anna);
  });

  it('rebutja els textos no vàlids i no en desa cap', async () => {
    for (const text of ['', '   ', '\u200B\u202E', 'a'.repeat(1001), 'hola\u0000']) {
      expect((await send(anna, text)).status).toBe(400);
    }
    const injection = await as(request(app).post(`/events/${event._id}/messages`), anna).send({ text: { $gt: '' } });
    expect(injection.status).toBe(400);
    expect(await MissatgeEsdeveniment.countDocuments()).toBe(0);
  });

  it('el model també rebutja un text no net escrit directament a MongoDB', async () => {
    const xat = await XatEsdeveniment.create({ eventId: event._id });
    await expect(MissatgeEsdeveniment.create({ xatId: xat._id, senderId: anna.id, text: ' amb espais ' }))
      .rejects.toThrow(mongoose.Error.ValidationError);
  });

  it('pagina l’historial sense perdre ni repetir missatges, també amb hores empatades', async () => {
    for (let i = 0; i < 9; i += 1) expect((await send(anna, `m${i}`)).status).toBe(201);
    const xat = await XatEsdeveniment.findOne({ eventId: event._id });
    const tie = new Date('2026-01-01T00:00:00Z');
    await MissatgeEsdeveniment.insertMany(['e0', 'e1', 'e2', 'e3'].map((text) => ({ xatId: xat._id, senderId: anna.id, text, createdAt: tie, updatedAt: tie })));
    const texts = [];
    let cursor = null;
    do {
      const res = await history(anna, { limit: '4', ...(cursor ? { before: cursor } : {}) });
      expect(res.status).toBe(200);
      texts.unshift(...res.body.items.map((item) => item.text));
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(texts).toHaveLength(13);
    expect(new Set(texts).size).toBe(13);
    expect(texts.slice(4)).toEqual(Array.from({ length: 9 }, (_, i) => `m${i}`));
  });

  it('rebutja un cursor d’una altra sala', async () => {
    const other = await Event.create({ code: 'XAT-3', title: 'Altre', startDate: event.startDate, endDate: event.endDate });
    await as(request(app).put(`/events/${other._id}/going`), anna);
    const foreign = await send(anna, 'a l’altra sala', other._id);
    await send(anna, 'aquí');
    const res = await history(anna, { before: foreign.body.id });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_CURSOR');
  });

  it('10 enviaments simultanis a un acte sense sala en creen una sola', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => send(anna, `cursa ${i}`)));
    expect(results.every((res) => res.status === 201)).toBe(true);
    expect(await XatEsdeveniment.countDocuments({ eventId: event._id })).toBe(1);
    expect(await MissatgeEsdeveniment.countDocuments()).toBe(10);
  });
});
