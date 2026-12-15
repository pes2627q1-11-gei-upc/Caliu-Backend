import { jest } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import Event from '../src/models/Event.js';
import Interaction from '../src/models/Interaction.js';
import MissatgeEsdeveniment from '../src/models/MissatgeEsdeveniment.js';
import Session from '../src/models/Session.js';
import User from '../src/models/User.js';
import XatEsdeveniment from '../src/models/XatEsdeveniment.js';
import { MAX_TEXT_LENGTH } from '../src/domain/eventMessage.js';
import { EVENT_MESSAGE_LIMIT, consumeEventMessageQuota, eventMessageRateLimiter } from '../src/middlewares/chatRateLimit.js';
import { mockEventMessageStore } from './eventMessageStore.js';

// #256: POST /events/{id}/messages. Mocked models, no MongoDB; the WebSocket broadcast is tested with a
// fake `broadcastToRoom` (the real broadcast is already tested in tests/chatRooms.test.js).
const TEST_ENV = { JWT_SECRET: 'caliu-event-messages-test-secret-32-bytes!', JWT_TTL_SECONDS: '3600' };
const savedEnv = Object.fromEntries(Object.keys(TEST_ENV).map((name) => [name, process.env[name]]));

const ALICE = '64b7f0c2a1b2c3d4e5f60801';
const BOB = '64b7f0c2a1b2c3d4e5f60802';
const CARLA = '64b7f0c2a1b2c3d4e5f60803';
const EVENT = '6710f1c2a1b2c3d4e5f60818';
const ROOM = '6810f1c2a1b2c3d4e5f60820';
const USERS = {
  [ALICE]: { _id: ALICE, username: 'Alice', avatarUrl: 'http://localhost:3000/users/a/avatar/1', email: 'alice@example.cat', sessionVersion: 0 },
  [BOB]: { _id: BOB, username: 'Bob', email: 'bob@example.cat', sessionVersion: 0 },
  [CARLA]: { _id: CARLA, username: 'Carla', email: 'carla@example.cat', sessionVersion: 0 },
};
const MEMBER_TYPES = { $in: ['going', 'attended'] };

let store;
let realtime;
let interactions;
const matches = (row, { userId, eventId, type }) => String(row.eventId) === String(eventId)
  && (userId === undefined || String(row.userId) === String(userId)) && type.$in.includes(row.type);

const bearer = (userId, { secret = TEST_ENV.JWT_SECRET, ...options } = {}) => `Bearer ${jwt.sign(
  { jti: randomBytes(32).toString('hex'), sessionVersion: 0 }, secret,
  { algorithm: 'HS256', subject: userId, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600, ...options },
)}`;
const post = (body, { id = EVENT, as = ALICE } = {}) => {
  const req = request(app).post(`/events/${id}/messages`);
  return (as ? req.set('Authorization', bearer(as)) : req).send(body);
};

beforeAll(() => Object.assign(process.env, TEST_ENV));
afterAll(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  delete app.locals.realtime;
});

beforeEach(() => {
  for (const id of Object.keys(USERS)) eventMessageRateLimiter.resetKey(id);
  jest.spyOn(User, 'findById').mockImplementation((id) => ({ lean: async () => structuredClone(USERS[id]) ?? null }));
  jest.spyOn(User, 'find').mockImplementation(({ _id: { $in: ids } }) => ({
    select: () => ({ lean: async () => ids.filter((id) => USERS[id]).map((id) => structuredClone(USERS[id])) }),
  }));
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(Event, 'exists').mockImplementation(async ({ _id }) => (String(_id) === EVENT ? { _id } : null));
  // Alice has checked in and Bob has marked «Hi aniré» (#253); Carla has only saved it as a favorite.
  interactions = [
    { userId: ALICE, eventId: EVENT, type: 'attended' },
    { userId: ALICE, eventId: EVENT, type: 'going' },
    { userId: BOB, eventId: EVENT, type: 'going' },
    { userId: CARLA, eventId: EVENT, type: 'favorite' },
  ];
  jest.spyOn(Interaction, 'exists').mockImplementation(async (filter) =>
    (interactions.some((row) => matches(row, filter)) ? { _id: 'i' } : null));
  jest.spyOn(Interaction, 'distinct').mockImplementation(async (field, filter) =>
    [...new Set(interactions.filter((row) => matches(row, filter)).map((row) => row[field]))]);
  store = mockEventMessageStore({ rooms: { [EVENT]: ROOM } });
  realtime = { broadcastToRoom: jest.fn().mockResolvedValue(1) };
  app.locals.realtime = realtime;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('#256 POST /events/{id}/messages', () => {
  it('desa el missatge, respon 201 i el difon a la sala amb el format del WebSocket', async () => {
    const res = await post({ text: 'Hola a tothom!' });
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const [saved] = store.saved;
    expect(saved).toMatchObject({ xatId: ROOM, senderId: ALICE, text: 'Hola a tothom!' });
    expect(res.body).toEqual({
      id: String(saved._id),
      eventId: EVENT,
      sender: { id: ALICE, username: 'Alice', avatarUrl: 'http://localhost:3000/users/a/avatar/1' },
      text: 'Hola a tothom!',
      createdAt: saved.createdAt.toISOString(),
      deletedAt: null,
    });
    expect(JSON.stringify(res.body)).not.toContain('@example.cat');
    expect(realtime.broadcastToRoom).toHaveBeenCalledWith(EVENT, { type: 'message', message: res.body });
    expect(Interaction.exists).toHaveBeenCalledWith({ userId: ALICE, eventId: EVENT, type: MEMBER_TYPES });
  });

  it('normalitza el text: treu els espais del voltant, passa a NFC i conserva els salts de línia', async () => {
    const res = await post({ text: '  Música\r\nen directe\t!  ' });
    expect(res.status).toBe(201);
    expect(res.body.text).toBe('Música\r\nen directe\t!');
  });

  it(`accepta exactament ${MAX_TEXT_LENGTH} caràcters, comptant cada emoji com un`, async () => {
    const text = '😀'.repeat(MAX_TEXT_LENGTH);
    expect((await post({ text })).body.text).toBe(text);
  });

  it('accepta l’identificador en majúscules i el desa en minúscules', async () => {
    const res = await post({ text: 'hola' }, { id: EVENT.toUpperCase() });
    expect(res.status).toBe(201);
    expect(res.body.eventId).toBe(EVENT);
  });

  it('crea la sala si l’esdeveniment encara no en té', async () => {
    store.rooms = {};
    const res = await post({ text: 'primer missatge' });
    expect(res.status).toBe(201);
    expect(XatEsdeveniment.findOneAndUpdate).toHaveBeenCalledWith(
      { eventId: EVENT }, { $setOnInsert: { eventId: EVENT } }, expect.objectContaining({ upsert: true }),
    );
    expect(String(store.saved[0].xatId)).toBe(store.rooms[EVENT]);
  });

  it('si dues peticions creen la sala alhora, la que perd la cursa fa servir la que ja existeix', async () => {
    store.rooms = {};
    XatEsdeveniment.findOneAndUpdate.mockImplementationOnce(async () => {
      store.rooms[EVENT] = ROOM; // the other request created it
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    });
    expect((await post({ text: 'cursa' })).status).toBe(201);
    expect(store.saved[0].xatId).toBe(ROOM);
  });

  it.each([
    ['sense cos', undefined],
    ['una llista', [{ text: 'hola' }]],
    ['sense text', {}],
    ['amb el text buit', { text: '' }],
    ['amb només espais', { text: '   \n ' }],
    ['amb un text que no és text', { text: 42 }],
    ['amb un objecte com a text', { text: { $ne: null } }],
    ['amb massa caràcters', { text: 'a'.repeat(MAX_TEXT_LENGTH + 1) }],
    ['amb caràcters de control', { text: 'hola\u0000' }],
    ['amb camps de més', { text: 'hola', senderId: CARLA }],
  ])('rebutja el cos %s amb 400 sense consultar MongoDB', async (_name, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(Event.exists).not.toHaveBeenCalled();
    expect(MissatgeEsdeveniment.create).not.toHaveBeenCalled();
  });

  it('el text no vàlid porta un codi estable', async () => {
    expect((await post({ text: '   ' })).body).toEqual({
      error: expect.stringContaining(`${MAX_TEXT_LENGTH} caràcters`), code: 'INVALID_TEXT',
    });
  });

  it.each([['un id no vàlid', 'no-es-un-id'], ['un esdeveniment inexistent', '6710f1c2a1b2c3d4e5f60899']])(
    'respon 404 amb %s', async (_name, id) => {
      const res = await post({ text: 'hola' }, { id });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'Esdeveniment no trobat' });
      expect(MissatgeEsdeveniment.create).not.toHaveBeenCalled();
    },
  );

  it('#253 qui només ha marcat «Hi aniré» (sense check-in) també hi pot escriure', async () => {
    const res = await post({ text: 'Quedem a l’entrada?' }, { as: BOB });
    expect(res.status).toBe(201);
    expect(res.body.sender.id).toBe(BOB);
  });

  it('respon 403 NOT_A_MEMBER si l’usuari no ha marcat «Hi aniré», i no desa ni difon res', async () => {
    const res = await post({ text: 'M’hi colo' }, { as: CARLA });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_A_MEMBER');
    expect(MissatgeEsdeveniment.create).not.toHaveBeenCalled();
    expect(realtime.broadcastToRoom).not.toHaveBeenCalled();
  });

  it('exigeix una sessió vàlida', async () => {
    expect((await post({ text: 'hola' }, { as: null })).status).toBe(401);
    Session.exists.mockResolvedValue(null);
    expect((await post({ text: 'hola' })).status).toBe(401);
    expect(MissatgeEsdeveniment.create).not.toHaveBeenCalled();
  });

  it('si la difusió falla, el missatge ja és desat i respon 201', async () => {
    realtime.broadcastToRoom.mockRejectedValueOnce(new Error('socket'));
    const res = await post({ text: 'desat igualment' });
    expect(res.status).toBe(201);
    expect(store.saved).toHaveLength(1);
    expect(console.error).toHaveBeenCalledWith('No s’ha pogut difondre un canvi del xat');
  });

  it('funciona sense el servidor de temps real (p. ex. en els tests o abans d’arrencar-lo)', async () => {
    delete app.locals.realtime;
    expect((await post({ text: 'sense WebSocket' })).status).toBe(201);
  });

  it('un error de MongoDB en crear la sala que no és de clau duplicada respon 500', async () => {
    store.rooms = {};
    XatEsdeveniment.findOneAndUpdate.mockRejectedValueOnce(new Error('connexió tallada'));
    expect((await post({ text: 'hola' })).status).toBe(500);
    expect(MissatgeEsdeveniment.create).not.toHaveBeenCalled();
  });

  it('si no es pot desar, respon 500 sense detalls interns', async () => {
    MissatgeEsdeveniment.create.mockRejectedValueOnce(new Error('mongodb://user:pass@host'));
    const res = await post({ text: 'hola' });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Error intern del servidor' });
    expect(realtime.broadcastToRoom).not.toHaveBeenCalled();
  });

  it('limita els missatges per usuari: el 31è en un minut respon 429', async () => {
    for (let i = 0; i < EVENT_MESSAGE_LIMIT; i += 1) expect((await post({ text: `missatge ${i}` })).status).toBe(201);
    const res = await post({ text: 'un de més' });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('RATE_LIMITED');
    expect((await post({ text: 'una altra persona' }, { as: CARLA })).status).toBe(403); // limit per user
  });

  it('el límit es comparteix amb el WebSocket: si ja n’ha enviat 30 per /ws, el POST respon 429', async () => {
    for (let i = 0; i < EVENT_MESSAGE_LIMIT; i += 1) await consumeEventMessageQuota(ALICE);
    expect((await post({ text: 'canvio de canal' })).status).toBe(429);
    expect(MissatgeEsdeveniment.create).not.toHaveBeenCalled();
  });
});

describe('#253 GET /events/{id}/chat', () => {
  const access = ({ id = EVENT, as = ALICE } = {}) => {
    const req = request(app).get(`/events/${id}/chat`);
    return as ? req.set('Authorization', bearer(as)) : req;
  };

  it('dona accés a la sala a qui ha marcat «Hi aniré», amb el nombre de membres', async () => {
    const res = await access({ as: BOB });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ id: ROOM, eventId: EVENT, memberCount: 2 }); // Alice (going + attended) counts once
    expect(Interaction.exists).toHaveBeenCalledWith({ userId: BOB, eventId: EVENT, type: MEMBER_TYPES });
  });

  it('també hi accedeix qui hi ha fet check-in sense haver marcat «Hi aniré»', async () => {
    interactions = interactions.filter((row) => !(row.userId === ALICE && row.type === 'going'));
    expect((await access()).status).toBe(200);
  });

  it('crea la sala si l’esdeveniment encara no en té', async () => {
    store.rooms = {};
    const res = await access();
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(store.rooms[EVENT]);
    expect(XatEsdeveniment.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  it('respon 403 NOT_A_MEMBER a qui no ha marcat «Hi aniré» i no crea cap sala', async () => {
    store.rooms = {};
    const res = await access({ as: CARLA });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: expect.stringContaining('Hi aniré'), code: 'NOT_A_MEMBER' });
    expect(XatEsdeveniment.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('en desmarcar «Hi aniré», es perd l’accés', async () => {
    expect((await access({ as: BOB })).status).toBe(200);
    interactions = interactions.filter((row) => row.userId !== BOB);
    expect((await access({ as: BOB })).status).toBe(403);
  });

  it.each([['un id no vàlid', 'no-es-un-id'], ['un esdeveniment inexistent', '6710f1c2a1b2c3d4e5f60899']])(
    'respon 404 amb %s', async (_name, id) => {
      expect((await access({ id })).status).toBe(404);
      expect(Interaction.exists).not.toHaveBeenCalled();
    },
  );

  it('exigeix una sessió vàlida', async () => {
    expect((await access({ as: null })).status).toBe(401);
  });

  it('si MongoDB falla, respon 500 sense detalls', async () => {
    Interaction.distinct.mockRejectedValueOnce(new Error('mongodb://user:pass@host'));
    const res = await access();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Error intern del servidor' });
  });
});

describe('#257 GET /events/{id}/messages', () => {
  const list = (query = {}, { id = EVENT, as = ALICE } = {}) => {
    const req = request(app).get(`/events/${id}/messages`).query(query);
    return as ? req.set('Authorization', bearer(as)) : req;
  };
  const T0 = Date.parse('2026-12-01T10:00:00Z');
  // n messages in the room, one per minute, alternating Alice and Bob.
  const seed = (n, { room = ROOM, sameTime = false } = {}) => Array.from({ length: n }, (_, i) => store.add({
    xatId: room, senderId: i % 2 ? BOB : ALICE, text: `missatge ${i}`, createdAt: new Date(T0 + (sameTime ? 0 : i * 60_000)),
  }));
  const texts = (res) => res.body.items.map((item) => item.text);

  it('retorna els més recents en ordre cronològic, amb el format dels missatges i sense el correu', async () => {
    const seeded = seed(3);
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      items: seeded.map((doc) => ({
        id: String(doc._id),
        eventId: EVENT,
        sender: String(doc.senderId) === ALICE
          ? { id: ALICE, username: 'Alice', avatarUrl: 'http://localhost:3000/users/a/avatar/1' }
          : { id: BOB, username: 'Bob', avatarUrl: null },
        text: doc.text,
        createdAt: doc.createdAt.toISOString(),
        deletedAt: null,
      })),
      nextCursor: null,
    });
    expect(JSON.stringify(res.body)).not.toContain('@example.cat');
  });

  it('pagina cap enrere amb nextCursor: cada pàgina és cronològica i no se’n perd ni repeteix cap', async () => {
    seed(5);
    const first = await list({ limit: '2' });
    expect(texts(first)).toEqual(['missatge 3', 'missatge 4']);
    expect(first.body.nextCursor).toBe(first.body.items[0].id);
    const second = await list({ limit: '2', before: first.body.nextCursor });
    expect(texts(second)).toEqual(['missatge 1', 'missatge 2']);
    const third = await list({ limit: '2', before: second.body.nextCursor });
    expect(texts(third)).toEqual(['missatge 0']);
    expect(third.body.nextCursor).toBeNull();
  });

  it('els missatges nous no desplacen les pàgines anteriors', async () => {
    seed(4);
    const first = await list({ limit: '2' });
    store.add({ xatId: ROOM, senderId: ALICE, text: 'nou', createdAt: new Date(T0 + 3_600_000) });
    expect(texts(await list({ limit: '2', before: first.body.nextCursor }))).toEqual(['missatge 0', 'missatge 1']);
  });

  it('desempata per id els missatges enviats al mateix mil·lisegon', async () => {
    const seeded = seed(5, { sameTime: true });
    const ids = [];
    let cursor;
    do {
      const res = await list({ limit: '2', ...(cursor ? { before: cursor } : {}) });
      ids.unshift(...res.body.items.map((item) => item.id));
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(ids).toEqual(seeded.map((doc) => String(doc._id)).sort((a, b) => a.localeCompare(b)));
  });

  it('per defecte en retorna 30 i, com a màxim, 100', async () => {
    seed(120);
    expect((await list()).body.items).toHaveLength(30);
    expect((await list({ limit: '500' })).body.items).toHaveLength(100);
  });

  it('mostra el perfil actual de l’emissor; d’un compte esborrat, només l’id', async () => {
    const gone = '64b7f0c2a1b2c3d4e5f60899';
    store.add({ xatId: ROOM, senderId: gone, text: 'de qui ja no hi és', createdAt: new Date(T0) });
    expect((await list()).body.items[0].sender).toEqual({ id: gone, username: null, avatarUrl: null });
  });

  it('una sala sense missatges, o un esdeveniment que encara no en té, retorna una llista buida sense crear-la', async () => {
    expect((await list()).body).toEqual({ items: [], nextCursor: null });
    store.rooms = {};
    expect((await list()).body).toEqual({ items: [], nextCursor: null });
    expect(XatEsdeveniment.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('també hi accedeix qui només ha marcat «Hi aniré»; qui no, rep 403', async () => {
    seed(1);
    expect((await list({}, { as: BOB })).status).toBe(200);
    const res = await list({}, { as: CARLA });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_A_MEMBER');
  });

  it.each([
    ['un paràmetre desconegut', { page: '2' }],
    ['limit 0', { limit: '0' }],
    ['limit no numèric', { limit: 'deu' }],
    ['limit decimal', { limit: '1.5' }],
    ['limit repetit', 'limit=2&limit=3'],
    ['before no vàlid', { before: 'no-es-un-id' }],
    ['before com a operador', 'before[$gt]=a'],
  ])('rebutja %s amb 400', async (_name, query) => {
    const res = await list(query);
    expect(res.status).toBe(400);
    expect(MissatgeEsdeveniment.find).not.toHaveBeenCalled();
  });

  it('rebutja amb 400 INVALID_CURSOR un before que no és un missatge d’aquesta sala', async () => {
    const [other] = seed(1, { room: '6810f1c2a1b2c3d4e5f60899' });
    seed(2);
    for (const before of [String(other._id), '6820f1c2a1b2c3d4e5f60999']) {
      const res = await list({ before });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_CURSOR');
    }
    store.rooms = {};
    expect((await list({ before: String(other._id) })).body.code).toBe('INVALID_CURSOR');
  });

  it.each([['un id no vàlid', 'no-es-un-id'], ['un esdeveniment inexistent', '6710f1c2a1b2c3d4e5f60899']])(
    'respon 404 amb %s', async (_name, id) => {
      expect((await list({}, { id })).status).toBe(404);
    },
  );

  it('exigeix una sessió vàlida', async () => {
    expect((await list({}, { as: null })).status).toBe(401);
  });
});

// #258: message API tests, with permissions and validation, common to the three chat endpoints.
describe('#258 permisos dels endpoints del xat', () => {
  const OTHER_EVENT = '6710f1c2a1b2c3d4e5f60819';
  const DAVID = '64b7f0c2a1b2c3d4e5f60804'; // check-in without «Hi aniré»
  const ERIC = '64b7f0c2a1b2c3d4e5f60805'; // «Hi aniré» on another event
  const FRAN = '64b7f0c2a1b2c3d4e5f60806'; // no interaction
  const ENDPOINTS = [
    ['GET /chat', (as) => request(app).get(`/events/${EVENT}/chat`).set('Authorization', as), 200],
    ['GET /messages', (as) => request(app).get(`/events/${EVENT}/messages`).set('Authorization', as), 200],
    ['POST /messages', (as) => request(app).post(`/events/${EVENT}/messages`).set('Authorization', as).send({ text: 'hola' }), 201],
  ];

  beforeEach(() => {
    for (const [id, username] of [[DAVID, 'David'], [ERIC, 'Eric'], [FRAN, 'Fran']]) {
      USERS[id] = { _id: id, username, email: `${username}@example.cat`, sessionVersion: 0 };
      eventMessageRateLimiter.resetKey(id);
    }
    interactions.push(
      { userId: DAVID, eventId: EVENT, type: 'attended' },
      { userId: ERIC, eventId: OTHER_EVENT, type: 'going' },
    );
  });

  describe.each(ENDPOINTS)('%s', (_name, call, okStatus) => {
    it.each([
      ['«Hi aniré» i check-in', ALICE],
      ['només «Hi aniré»', BOB],
      ['només check-in', DAVID],
    ])('hi accedeix qui té %s', async (_who, userId) => {
      expect((await call(bearer(userId))).status).toBe(okStatus);
    });

    it.each([
      ['només l’ha guardat com a preferit', CARLA],
      ['va a un altre esdeveniment', ERIC],
      ['no hi té cap relació', FRAN],
    ])('respon 403 NOT_A_MEMBER a qui %s, sense crear la sala ni desar res', async (_who, userId) => {
      store.rooms = {};
      const res = await call(bearer(userId));
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: expect.stringContaining('Hi aniré'), code: 'NOT_A_MEMBER' });
      expect(XatEsdeveniment.findOneAndUpdate).not.toHaveBeenCalled();
      expect(MissatgeEsdeveniment.create).not.toHaveBeenCalled();
    });

    it('en desmarcar «Hi aniré», perd l’accés a l’instant', async () => {
      expect((await call(bearer(BOB))).status).toBe(okStatus);
      interactions = interactions.filter((row) => row.userId !== BOB);
      expect((await call(bearer(BOB))).status).toBe(403);
    });

    it.each([
      ['sense capçalera', () => undefined],
      ['amb un esquema que no és Bearer', () => 'Basic YWxpY2U6c2VjcmV0'],
      ['amb un token mal format', () => 'Bearer no.es.jwt'],
      ['amb un token caducat', () => bearer(ALICE, { expiresIn: -60 })],
      ['amb un token signat amb una altra clau', () => bearer(ALICE, { secret: 'una-altra-clau-de-com-a-minim-32-bytes!' })],
      ['amb un token d’una altra audiència', () => bearer(ALICE, { audience: 'una-altra-app' })],
      ['d’un usuari esborrat', () => bearer('64b7f0c2a1b2c3d4e5f60899')],
    ])('respon 401 %s', async (_case, header) => {
      const value = header();
      const res = value ? await call(value) : await call(undefined).unset('Authorization');
      expect(res.status).toBe(401);
      expect(MissatgeEsdeveniment.create).not.toHaveBeenCalled();
    });

    it('respon 401 si la sessió s’ha tancat (logout)', async () => {
      Session.exists.mockResolvedValue(null);
      expect((await call(bearer(ALICE))).status).toBe(401);
    });
  });

  it('l’historial d’una sala no mostra els missatges d’una altra', async () => {
    store.add({ xatId: ROOM, senderId: ALICE, text: 'd’aquesta sala' });
    store.add({ xatId: '6810f1c2a1b2c3d4e5f60899', senderId: ALICE, text: 'd’una altra sala' });
    const res = await request(app).get(`/events/${EVENT}/messages`).set('Authorization', bearer(ALICE));
    expect(res.body.items.map((item) => item.text)).toEqual(['d’aquesta sala']);
  });
});

describe('#258 validació de POST /events/{id}/messages', () => {
  const raw = (body, type = 'application/json') => request(app).post(`/events/${EVENT}/messages`)
    .set('Authorization', bearer(ALICE)).set('Content-Type', type).send(body);

  it.each([
    ['un espai de zero amplada', '\u200B'],
    ['diversos caràcters de format invisibles', '\u200B\u200C\u2060'],
    ['un canvi de direcció del text', '\u202E'],
    ['espais no separables i ideogràfics', '\u00A0\u3000'],
  ])('rebutja un text format només per %s', async (_name, text) => {
    const res = await post({ text });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_TEXT');
    expect(MissatgeEsdeveniment.create).not.toHaveBeenCalled();
  });

  it.each([
    ['un emoji compost (amb U+200D)', '👨\u200D👩\u200D👧'],
    ['un espai de zero amplada enmig', 'ho\u200Bla'],
    ['1000 caràcters amb accents combinats (NFC)', 'é'.repeat(MAX_TEXT_LENGTH)],
  ])('accepta %s', async (_name, text) => {
    const res = await post({ text });
    expect(res.status).toBe(201);
    expect([...res.body.text]).toHaveLength([...text.normalize('NFC')].length);
  });

  it('rebutja un JSON mal format amb 400 i el format d’error comú', async () => {
    const res = await raw('{"text": "hola"');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'JSON no vàlid' });
  });

  it('rebutja un cos que no és JSON', async () => {
    expect((await raw('text=hola', 'application/x-www-form-urlencoded')).status).toBe(400);
    expect((await raw('hola', 'text/plain')).status).toBe(400);
    expect(MissatgeEsdeveniment.create).not.toHaveBeenCalled();
  });

  it('rebutja un cos massa gran amb 413', async () => {
    const res = await post({ text: 'a'.repeat(200 * 1024) });
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: 'Petició massa gran' });
  });

  it.each([
    ['un text amb operadors de MongoDB', { text: { $gt: '' } }],
    ['una llista de textos', { text: ['hola', 'adeu'] }],
    ['text null', { text: null }],
    ['un booleà', { text: true }],
  ])('rebutja %s amb 400 INVALID_TEXT', async (_name, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_TEXT');
  });

  it('no deixa triar l’emissor, la sala ni l’hora des del cos', async () => {
    for (const extra of [{ senderId: BOB }, { xatId: ROOM }, { createdAt: '2020-01-01T00:00:00Z' }, { eventId: EVENT }]) {
      expect((await post({ text: 'hola', ...extra })).status).toBe(400);
    }
    expect(MissatgeEsdeveniment.create).not.toHaveBeenCalled();
  });
});

describe('#266 DELETE /events/{id}/messages/{messageId}', () => {
  const remove = (messageId, { id = EVENT, as = ALICE } = {}) => {
    const req = request(app).delete(`/events/${id}/messages/${messageId}`);
    return as ? req.set('Authorization', bearer(as)) : req;
  };
  const history = (query = {}) => request(app).get(`/events/${EVENT}/messages`).query(query).set('Authorization', bearer(ALICE));
  const T0 = Date.parse('2026-12-01T10:00:00Z');
  let mine;
  let bobs;

  beforeEach(() => {
    mine = store.add({ xatId: ROOM, senderId: ALICE, text: 'missatge de l’Alice', createdAt: new Date(T0) });
    bobs = store.add({ xatId: ROOM, senderId: BOB, text: 'missatge del Bob', createdAt: new Date(T0 + 60_000) });
  });

  it('l’autor l’esborra: respon 204, es conserva el document i se n’elimina el text', async () => {
    const res = await remove(String(mine._id));
    expect(res.status).toBe(204);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(mine.deletedAt).toBeInstanceOf(Date);
    expect(mine).not.toHaveProperty('text');
    expect(store.saved).toHaveLength(2);
    expect(MissatgeEsdeveniment.updateOne).toHaveBeenCalledWith(
      { _id: mine._id, deletedAt: null }, { $set: { deletedAt: expect.any(Date) }, $unset: { text: 1 } },
    );
  });

  it('a l’historial queda al seu lloc, sense text i amb l’hora de l’esborrat', async () => {
    await remove(String(mine._id));
    const { items } = (await history()).body;
    expect(items.map((item) => item.id)).toEqual([String(mine._id), String(bobs._id)]);
    expect(items[0]).toMatchObject({ text: null, deletedAt: mine.deletedAt.toISOString(), sender: { id: ALICE } });
    expect(items[1]).toMatchObject({ text: 'missatge del Bob', deletedAt: null });
  });

  it('un missatge esborrat continua servint de cursor per paginar', async () => {
    await remove(String(bobs._id), { as: BOB });
    const res = await history({ before: String(bobs._id) });
    expect(res.status).toBe(200);
    expect(res.body.items.map((item) => item.text)).toEqual(['missatge de l’Alice']);
  });

  it('és idempotent: tornar-lo a esborrar respon 204 i conserva l’hora del primer esborrat', async () => {
    await remove(String(mine._id));
    const first = mine.deletedAt;
    expect((await remove(String(mine._id))).status).toBe(204);
    expect(mine.deletedAt).toBe(first);
  });

  it('respon 403 NOT_MESSAGE_OWNER si el missatge és d’una altra persona, i no el toca', async () => {
    const res = await remove(String(bobs._id));
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Només pots esborrar els teus missatges', code: 'NOT_MESSAGE_OWNER' });
    expect(bobs.text).toBe('missatge del Bob');
    expect(bobs.deletedAt).toBeUndefined();
    expect(MissatgeEsdeveniment.updateOne).not.toHaveBeenCalled();
  });

  it('l’autor pot esborrar el seu missatge encara que ja no sigui membre de la sala', async () => {
    interactions = interactions.filter((row) => row.userId !== BOB);
    expect((await remove(String(bobs._id), { as: BOB })).status).toBe(204);
    expect(bobs.deletedAt).toBeInstanceOf(Date);
  });

  it.each([
    ['un id de missatge no vàlid', () => 'no-es-un-id', {}],
    ['un missatge que no existeix', () => '6820f1c2a1b2c3d4e5f60999', {}],
    ['un missatge d’una altra sala', () => String(store.add({ xatId: '6810f1c2a1b2c3d4e5f60899', senderId: ALICE, text: 'altra sala' })._id), {}],
    ['un esdeveniment que no existeix', () => String(mine._id), { id: '6710f1c2a1b2c3d4e5f60899' }],
    ['un id d’esdeveniment no vàlid', () => String(mine._id), { id: 'no-es-un-id' }],
  ])('respon 404 amb %s', async (_name, messageId, options) => {
    const res = await remove(messageId(), options);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Missatge no trobat' });
    expect(MissatgeEsdeveniment.updateOne).not.toHaveBeenCalled();
  });

  it('respon 404 si l’esdeveniment encara no té sala', async () => {
    store.rooms = {};
    expect((await remove(String(mine._id))).status).toBe(404);
  });

  it('exigeix una sessió vàlida', async () => {
    expect((await remove(String(mine._id), { as: null })).status).toBe(401);
    Session.exists.mockResolvedValue(null);
    expect((await remove(String(mine._id))).status).toBe(401);
    expect(MissatgeEsdeveniment.updateOne).not.toHaveBeenCalled();
  });

  it('si MongoDB falla, respon 500 sense detalls', async () => {
    MissatgeEsdeveniment.updateOne.mockRejectedValueOnce(new Error('mongodb://user:pass@host'));
    const res = await remove(String(mine._id));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Error intern del servidor' });
  });
});

// #267: broadcast of the deletion over the WebSocket (with a fake broadcastToRoom; the real broadcast is in
// chatRooms.test.js).
describe('#267 difusió de l’esborrat', () => {
  const remove = (messageId, as = ALICE) => request(app).delete(`/events/${EVENT}/messages/${messageId}`).set('Authorization', bearer(as));
  let mine;

  beforeEach(() => {
    mine = store.add({ xatId: ROOM, senderId: ALICE, text: 'l’esborraré' });
  });

  it('el primer esborrat es difon a la sala com a message_deleted', async () => {
    expect((await remove(String(mine._id))).status).toBe(204);
    expect(realtime.broadcastToRoom).toHaveBeenCalledTimes(1);
    expect(realtime.broadcastToRoom).toHaveBeenCalledWith(EVENT, {
      type: 'message_deleted', eventId: EVENT, messageId: String(mine._id), deletedAt: mine.deletedAt.toISOString(),
    });
  });

  it('tornar-lo a esborrar no el torna a difondre', async () => {
    await remove(String(mine._id));
    await remove(String(mine._id));
    expect(realtime.broadcastToRoom).toHaveBeenCalledTimes(1);
  });

  it('no difon res si l’esborrat es rebutja', async () => {
    expect((await remove(String(mine._id), BOB)).status).toBe(403);
    expect((await remove('6820f1c2a1b2c3d4e5f60999')).status).toBe(404);
    expect((await request(app).delete(`/events/${EVENT}/messages/${mine._id}`)).status).toBe(401);
    expect(realtime.broadcastToRoom).not.toHaveBeenCalled();
  });

  it('si la difusió falla, l’esborrat ja és desat i respon 204', async () => {
    realtime.broadcastToRoom.mockRejectedValueOnce(new Error('socket'));
    expect((await remove(String(mine._id))).status).toBe(204);
    expect(mine.deletedAt).toBeInstanceOf(Date);
    expect(console.error).toHaveBeenCalledWith('No s’ha pogut difondre un canvi del xat');
  });
});

describe('#256 model MissatgeEsdeveniment', () => {
  const message = (text) => new MissatgeEsdeveniment({ xatId: ROOM, senderId: ALICE, text });

  it('desa la sala, l’emissor, el text i les dates a la col·lecció missatgesEsdeveniment', async () => {
    expect(MissatgeEsdeveniment.collection.collectionName).toBe('missatgesEsdeveniment');
    await expect(message('hola').validate()).resolves.toBeUndefined();
    expect(MissatgeEsdeveniment.schema.path('createdAt')).toBeDefined();
    expect(MissatgeEsdeveniment.schema.indexes()).toContainEqual([{ xatId: 1, createdAt: -1, _id: -1 }, expect.any(Object)]);
  });

  it.each([['buit', ''], ['amb espais al voltant', ' hola '], ['massa llarg', 'a'.repeat(MAX_TEXT_LENGTH + 1)]])(
    'rebutja un text %s encara que s’escrigui sense passar per l’API', async (_name, text) => {
      await expect(message(text).validate()).rejects.toThrow();
    },
  );

  it('#266 un missatge esborrat no té text; un de no esborrat l’ha de tenir', async () => {
    await expect(new MissatgeEsdeveniment({ xatId: ROOM, senderId: ALICE, deletedAt: new Date() }).validate()).resolves.toBeUndefined();
    await expect(new MissatgeEsdeveniment({ xatId: ROOM, senderId: ALICE }).validate()).rejects.toThrow(/text/);
    expect(message('hola').deletedAt).toBeNull();
  });

  it('exigeix la sala i l’emissor', async () => {
    await expect(new MissatgeEsdeveniment({ text: 'hola' }).validate()).rejects.toThrow(/xatId|senderId/);
  });
});
