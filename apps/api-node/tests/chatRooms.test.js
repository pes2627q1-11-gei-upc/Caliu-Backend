import { jest } from '@jest/globals';
import { WebSocket } from 'ws';
import request from 'supertest';
import app from '../src/app.js';
import Event from '../src/models/Event.js';
import User from '../src/models/User.js';
import Session from '../src/models/Session.js';
import Interaction from '../src/models/Interaction.js';
import { REALTIME_PATH } from '../src/sockets/realtime.js';
import { CHAT_ERRORS, MAX_TEXT_LENGTH } from '../src/sockets/chatRooms.js';
import MissatgeEsdeveniment from '../src/models/MissatgeEsdeveniment.js';
import { EVENT_MESSAGE_LIMIT, eventMessageRateLimiter } from '../src/middlewares/chatRateLimit.js';
import { signTestToken, useRealtimeServer } from './realtimeTestServer.js';
import { mockEventMessageStore } from './eventMessageStore.js';

// #263: difusió dels missatges nous als membres connectats d'una sala (sala = esdeveniment, membres =
// assistents). Servidor HTTP real en un port efímer; models simulats, cap MongoDB.
const ALICE = '64b7f0c2a1b2c3d4e5f60701';
const BOB = '64b7f0c2a1b2c3d4e5f60702';
const CARLA = '64b7f0c2a1b2c3d4e5f60703';
const EVENT = '6710f1c2a1b2c3d4e5f60718';
const OTHER_EVENT = '6710f1c2a1b2c3d4e5f60719';
const rt = useRealtimeServer({ heartbeatIntervalMs: 60_000, authTimeoutMs: 1000 });
let users;
let interactions;
let store;

const sameId = (a, b) => String(a) === String(b);
const typeMatches = (type, filter) => (filter.$in ? filter.$in.includes(type) : type === filter);
const attendees = (filter) => interactions.filter((row) => typeMatches(row.type, filter.type)
  && sameId(row.eventId, filter.eventId) && (filter.userId === undefined || sameId(row.userId, filter.userId)));

const token = (userId) => signTestToken({ subject: userId });

// Client de prova: guarda tots els missatges rebuts i permet esperar el següent d'un tipus.
async function connectAs(userId) {
  const ws = new WebSocket(`${rt.url}${REALTIME_PATH}`, { headers: { Authorization: `Bearer ${token(userId)}` } });
  ws.on('error', () => {});
  ws.inbox = [];
  ws.waiters = [];
  ws.on('message', (data) => {
    const message = JSON.parse(data.toString('utf8'));
    const waiter = ws.waiters.find((entry) => entry.type === message.type);
    if (waiter) {
      ws.waiters.splice(ws.waiters.indexOf(waiter), 1);
      waiter.resolve(message);
    } else {
      ws.inbox.push(message);
    }
  });
  rt.clients.push(ws);
  await next(ws, 'auth_ok');
  return ws;
}

function next(ws, type) {
  const index = ws.inbox.findIndex((message) => message.type === type);
  if (index !== -1) return Promise.resolve(ws.inbox.splice(index, 1)[0]);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ha arribat cap "${type}"`)), 2000);
    ws.waiters.push({ type, resolve: (message) => { clearTimeout(timer); resolve(message); } });
  });
}

const sendJson = (ws, payload) => ws.send(JSON.stringify(payload));
const chat = (ws, text, extra = {}) => sendJson(ws, { type: 'message', eventId: EVENT, text, ...extra });
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

beforeEach(() => {
  users = {
    [ALICE]: { _id: ALICE, username: 'Alice', avatarUrl: 'http://localhost:3000/users/a/avatar/1', email: 'alice@example.cat', sessionVersion: 0 },
    [BOB]: { _id: BOB, username: 'Bob', email: 'bob@example.cat', sessionVersion: 0 },
    [CARLA]: { _id: CARLA, username: 'Carla', email: 'carla@example.cat', sessionVersion: 0 },
  };
  // Membres d'EVENT: Alice hi ha fet check-in i Bob ha marcat «Hi aniré» (#253). Carla només l'ha guardat com
  // a preferit i assisteix a OTHER_EVENT.
  interactions = [
    { userId: ALICE, eventId: EVENT, type: 'attended' },
    { userId: BOB, eventId: EVENT, type: 'going' },
    { userId: CARLA, eventId: EVENT, type: 'favorite' },
    { userId: CARLA, eventId: OTHER_EVENT, type: 'attended' },
  ];
  jest.spyOn(User, 'findById').mockImplementation((id) => ({ lean: async () => structuredClone(users[id]) }));
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(Interaction, 'exists').mockImplementation(async (filter) => (attendees(filter).length ? { _id: 'i' } : null));
  jest.spyOn(Interaction, 'distinct').mockImplementation(async (field, filter) =>
    [...new Set(attendees(filter).map((row) => row[field]))]);
  store = mockEventMessageStore();
  for (const id of [ALICE, BOB, CARLA]) eventMessageRateLimiter.resetKey(id);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('#263 difusió als membres connectats', () => {
  it('difon el missatge a tots els assistents connectats, inclòs l’emissor, i a ningú més', async () => {
    const alice = await connectAs(ALICE);
    const bob = await connectAs(BOB);
    const carla = await connectAs(CARLA);

    chat(alice, 'Hola a tothom!');
    const [toAlice, toBob] = await Promise.all([next(alice, 'message'), next(bob, 'message')]);

    expect(toBob).toEqual(toAlice);
    expect(toBob).toEqual({
      type: 'message',
      message: {
        id: expect.stringMatching(/^[a-f0-9]{24}$/),
        eventId: EVENT,
        sender: { id: ALICE, username: 'Alice', avatarUrl: 'http://localhost:3000/users/a/avatar/1' },
        text: 'Hola a tothom!',
        createdAt: expect.any(String),
        deletedAt: null,
      },
    });
    expect(Number.isNaN(Date.parse(toBob.message.createdAt))).toBe(false);
    await settle();
    expect(carla.inbox).toEqual([]);
  });

  it('no exposa el correu de l’emissor (perfil públic, RNF-12)', async () => {
    const alice = await connectAs(ALICE);
    const bob = await connectAs(BOB);
    chat(bob, 'Sense avatar');
    const received = await next(alice, 'message');
    expect(received.message.sender).toEqual({ id: BOB, username: 'Bob', avatarUrl: null });
    expect(JSON.stringify(received)).not.toContain('@example.cat');
  });

  it('arriba a totes les connexions obertes de cada membre', async () => {
    const alice = await connectAs(ALICE);
    const bobPhone = await connectAs(BOB);
    const bobWeb = await connectAs(BOB);
    chat(alice, 'Multi dispositiu');
    const received = await Promise.all([next(bobPhone, 'message'), next(bobWeb, 'message')]);
    expect(received.map((message) => message.message.text)).toEqual(['Multi dispositiu', 'Multi dispositiu']);
  });

  it('els membres desconnectats no reben res i no trenquen la difusió', async () => {
    const alice = await connectAs(ALICE);
    const bob = await connectAs(BOB);
    bob.close();
    await new Promise((resolve) => bob.once('close', resolve));
    chat(alice, 'Hi ha algú?');
    await expect(next(alice, 'message')).resolves.toMatchObject({ message: { text: 'Hi ha algú?' } });
  });

  it('confirma l’enviament a l’emissor quan envia clientId', async () => {
    const alice = await connectAs(ALICE);
    const bob = await connectAs(BOB);
    chat(alice, 'Amb confirmació', { clientId: 'local-1' });
    const [ack, broadcast] = await Promise.all([next(alice, 'message_ack'), next(alice, 'message')]);
    expect(ack).toEqual({ type: 'message_ack', clientId: 'local-1', messageId: broadcast.message.id });
    await next(bob, 'message');
    await settle();
    expect(bob.inbox).toEqual([]); // la confirmació només és per a l’emissor
  });

  it('respecta l’ordre d’enviament encara que la consulta de pertinença tardi', async () => {
    let first = true;
    Interaction.exists.mockImplementation(async (filter) => {
      if (first) {
        first = false;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return attendees(filter).length ? { _id: 'i' } : null;
    });
    const alice = await connectAs(ALICE);
    const bob = await connectAs(BOB);
    chat(alice, 'primer');
    chat(alice, 'segon');
    const texts = [(await next(bob, 'message')).message.text, (await next(bob, 'message')).message.text];
    expect(texts).toEqual(['primer', 'segon']);
  });

  it('normalitza el text: treu els espais del voltant i conserva els salts de línia', async () => {
    const alice = await connectAs(ALICE);
    chat(alice, '  línia 1\r\nlínia 2\tfinal  ');
    await expect(next(alice, 'message')).resolves.toMatchObject({ message: { text: 'línia 1\r\nlínia 2\tfinal' } });
  });

  it(`accepta exactament ${MAX_TEXT_LENGTH} caràcters (comptant emojis com un)`, async () => {
    const alice = await connectAs(ALICE);
    const text = '😀'.repeat(MAX_TEXT_LENGTH);
    chat(alice, text);
    await expect(next(alice, 'message')).resolves.toMatchObject({ message: { text } });
  });

  it('broadcastToRoom es pot fer servir des d’altres mòduls i retorna quants sockets ha arribat', async () => {
    const alice = await connectAs(ALICE);
    await connectAs(CARLA);
    await expect(rt.realtime.broadcastToRoom(EVENT, { type: 'message', message: { text: 'des de REST' } })).resolves.toBe(1);
    await expect(next(alice, 'message')).resolves.toEqual({ type: 'message', message: { text: 'des de REST' } });
  });
});

describe('#256 persistència dels missatges del WebSocket', () => {
  it('desa el missatge a la sala abans de difondre’l, amb el mateix id', async () => {
    const alice = await connectAs(ALICE);
    chat(alice, '  Ho desem  ');
    const received = await next(alice, 'message');
    expect(store.saved).toHaveLength(1);
    const [saved] = store.saved;
    expect(saved).toMatchObject({ xatId: store.rooms[EVENT], senderId: ALICE, text: 'Ho desem' });
    expect(received.message).toMatchObject({ id: String(saved._id), createdAt: saved.createdAt.toISOString() });
  });

  it('no desa res si l’emissor no és membre o el text no és vàlid', async () => {
    const carla = await connectAs(CARLA);
    chat(carla, 'No soc assistent');
    await next(carla, 'error');
    chat(carla, '   ');
    await next(carla, 'error');
    expect(MissatgeEsdeveniment.create).not.toHaveBeenCalled();
  });

  it(`aplica el mateix límit que REST: a partir del missatge ${EVENT_MESSAGE_LIMIT + 1} en un minut respon RATE_LIMITED`, async () => {
    const alice = await connectAs(ALICE);
    for (let i = 0; i < EVENT_MESSAGE_LIMIT; i += 1) chat(alice, `missatge ${i}`);
    chat(alice, 'un de més', { clientId: 'massa' });
    await expect(next(alice, 'error')).resolves.toEqual({
      type: 'error', code: 'RATE_LIMITED', error: CHAT_ERRORS.RATE_LIMITED, clientId: 'massa',
    });
    expect(store.saved).toHaveLength(EVENT_MESSAGE_LIMIT);
    const bob = await connectAs(BOB); // el límit és per usuari
    chat(bob, 'jo encara puc');
    await expect(next(bob, 'message')).resolves.toMatchObject({ message: { text: 'jo encara puc' } });
  });

  it('si no es pot desar, respon INTERNAL_ERROR i no difon res', async () => {
    const alice = await connectAs(ALICE);
    const bob = await connectAs(BOB);
    MissatgeEsdeveniment.create.mockRejectedValueOnce(new Error('mongodb://user:pass@host'));
    chat(alice, 'es perdrà');
    await expect(next(alice, 'error')).resolves.toMatchObject({ code: 'INTERNAL_ERROR' });
    await settle();
    expect(bob.inbox).toEqual([]);
  });
});

// #267: l'esborrat d'un missatge (DELETE /events/{id}/messages/{messageId}) arriba en temps real als membres.
describe('#267 difusió de l’esborrat en temps real i permisos', () => {
  const remove = (userId, messageId) => request(app)
    .delete(`/events/${EVENT}/messages/${messageId}`).set('Authorization', `Bearer ${token(userId)}`);
  // Alice escriu un missatge pel WebSocket i tothom el rep; retorna el missatge.
  async function aliceWrites(sockets) {
    chat(sockets[0], 'l’esborraré');
    const received = await Promise.all(sockets.filter((ws) => ws.member).map((ws) => next(ws, 'message')));
    return received[0].message;
  }

  beforeEach(() => {
    app.locals.realtime = rt.realtime;
    jest.spyOn(Event, 'exists').mockImplementation(async ({ _id }) => ([EVENT, OTHER_EVENT].includes(String(_id)) ? { _id } : null));
  });
  afterEach(() => { delete app.locals.realtime; });

  it('l’autor l’esborra i tots els membres connectats reben message_deleted; la resta, res', async () => {
    const alice = Object.assign(await connectAs(ALICE), { member: true });
    const bob = Object.assign(await connectAs(BOB), { member: true });
    const carla = await connectAs(CARLA); // preferit d'EVENT i membre d'OTHER_EVENT
    const message = await aliceWrites([alice, bob, carla]);
    expect((await remove(ALICE, message.id)).status).toBe(204);
    const [toAlice, toBob] = await Promise.all([next(alice, 'message_deleted'), next(bob, 'message_deleted')]);
    expect(toBob).toEqual(toAlice);
    expect(toBob).toEqual({ type: 'message_deleted', eventId: EVENT, messageId: message.id, deletedAt: expect.any(String) });
    await settle();
    expect(carla.inbox).toEqual([]);
  });

  it('ningú més pot esborrar-lo: un altre membre rep 403 i no es difon res', async () => {
    const alice = Object.assign(await connectAs(ALICE), { member: true });
    const bob = Object.assign(await connectAs(BOB), { member: true });
    const message = await aliceWrites([alice, bob]);
    const res = await remove(BOB, message.id);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_MESSAGE_OWNER');
    expect((await remove(CARLA, message.id)).status).toBe(403);
    await settle();
    expect([...alice.inbox, ...bob.inbox]).toEqual([]);
  });

  it('l’esborrat es difon un sol cop encara que es repeteixi el DELETE', async () => {
    const alice = Object.assign(await connectAs(ALICE), { member: true });
    const bob = Object.assign(await connectAs(BOB), { member: true });
    const message = await aliceWrites([alice, bob]);
    await remove(ALICE, message.id);
    await next(bob, 'message_deleted');
    expect((await remove(ALICE, message.id)).status).toBe(204);
    await settle();
    expect(bob.inbox).toEqual([]);
  });

  it('qui ha deixat de ser membre pot esborrar el seu missatge, però ja no rep l’avís', async () => {
    const alice = Object.assign(await connectAs(ALICE), { member: true });
    const bob = Object.assign(await connectAs(BOB), { member: true });
    chat(bob, 'me’n desdic');
    const { message } = await next(alice, 'message');
    await next(bob, 'message');
    interactions = interactions.filter((row) => !(row.userId === BOB && row.eventId === EVENT));
    expect((await remove(BOB, message.id)).status).toBe(204);
    await expect(next(alice, 'message_deleted')).resolves.toMatchObject({ messageId: message.id });
    await settle();
    expect(bob.inbox).toEqual([]);
  });

  it('l’esborrat d’una sala no arriba als membres d’una altra', async () => {
    const alice = Object.assign(await connectAs(ALICE), { member: true });
    const carla = await connectAs(CARLA);
    const message = await aliceWrites([alice]);
    await remove(ALICE, message.id);
    await next(alice, 'message_deleted');
    await settle();
    expect(carla.inbox).toEqual([]);
  });
});

describe('#263 només els membres poden escriure', () => {
  it('rebutja un usuari que no assisteix a l’esdeveniment i no difon res', async () => {
    const alice = await connectAs(ALICE);
    const carla = await connectAs(CARLA); // només l’ha guardat com a preferit
    chat(carla, 'M’hi colo', { clientId: 'c-1' });
    await expect(next(carla, 'error')).resolves.toEqual({
      type: 'error', code: 'NOT_A_MEMBER', error: CHAT_ERRORS.NOT_A_MEMBER, clientId: 'c-1',
    });
    await settle();
    expect(alice.inbox).toEqual([]);
    expect(Interaction.exists).toHaveBeenCalledWith({ userId: CARLA, eventId: EVENT, type: { $in: ['going', 'attended'] } });
  });

  it('#253 qui marca «Hi aniré» pot escriure-hi i rebre’n; qui ho desmarca en deixa de ser membre', async () => {
    const alice = await connectAs(ALICE);
    const carla = await connectAs(CARLA);
    interactions.push({ userId: CARLA, eventId: EVENT, type: 'going' });
    chat(carla, 'Ja hi aniré!');
    await expect(next(alice, 'message')).resolves.toMatchObject({ message: { text: 'Ja hi aniré!' } });
    await expect(next(carla, 'message')).resolves.toMatchObject({ message: { text: 'Ja hi aniré!' } });
    interactions = interactions.filter((row) => !(row.userId === CARLA && row.eventId === EVENT && row.type === 'going'));
    chat(alice, 'Carla ja no ho veu');
    await next(alice, 'message');
    chat(carla, 'I jo?');
    await expect(next(carla, 'error')).resolves.toMatchObject({ code: 'NOT_A_MEMBER' });
    expect(carla.inbox).toEqual([]);
  });

  it('cada sala és independent', async () => {
    const alice = await connectAs(ALICE);
    const carla = await connectAs(CARLA);
    sendJson(carla, { type: 'message', eventId: OTHER_EVENT, text: 'Sala meva' });
    await expect(next(carla, 'message')).resolves.toMatchObject({ message: { eventId: OTHER_EVENT } });
    await settle();
    expect(alice.inbox).toEqual([]);
  });
});

describe('#263 validació i errors sense tancar el socket', () => {
  it.each([
    ['JSON invàlid', 'no és json', 'INVALID_MESSAGE'],
    ['una llista', JSON.stringify([1, 2]), 'INVALID_MESSAGE'],
    ['null', 'null', 'INVALID_MESSAGE'],
    ['un tipus desconegut', JSON.stringify({ type: 'typing', eventId: EVENT }), 'UNKNOWN_TYPE'],
    ['sense eventId', JSON.stringify({ type: 'message', text: 'hola' }), 'INVALID_EVENT'],
    ['un eventId no vàlid', JSON.stringify({ type: 'message', eventId: { $ne: null }, text: 'hola' }), 'INVALID_EVENT'],
    ['sense text', JSON.stringify({ type: 'message', eventId: EVENT }), 'INVALID_TEXT'],
    ['text buit', JSON.stringify({ type: 'message', eventId: EVENT, text: '   ' }), 'INVALID_TEXT'],
    ['text no textual', JSON.stringify({ type: 'message', eventId: EVENT, text: 42 }), 'INVALID_TEXT'],
    ['text massa llarg', JSON.stringify({ type: 'message', eventId: EVENT, text: 'a'.repeat(MAX_TEXT_LENGTH + 1) }), 'INVALID_TEXT'],
    ['caràcters de control', JSON.stringify({ type: 'message', eventId: EVENT, text: 'hola\u0000' }), 'INVALID_TEXT'],
    ['només caràcters invisibles (#258)', JSON.stringify({ type: 'message', eventId: EVENT, text: '\u200B\u202E' }), 'INVALID_TEXT'],
  ])('respon un error amb %s i el socket continua funcionant', async (_name, raw, code) => {
    const alice = await connectAs(ALICE);
    alice.send(raw);
    await expect(next(alice, 'error')).resolves.toEqual({ type: 'error', code, error: CHAT_ERRORS[code] });
    chat(alice, 'encara hi soc');
    await expect(next(alice, 'message')).resolves.toMatchObject({ message: { text: 'encara hi soc' } });
  });

  it('rebutja els missatges binaris', async () => {
    const alice = await connectAs(ALICE);
    alice.send(Buffer.from('binari'), { binary: true });
    await expect(next(alice, 'error')).resolves.toMatchObject({ code: 'INVALID_MESSAGE' });
  });

  it('ignora un clientId massa llarg o que no és text', async () => {
    const alice = await connectAs(ALICE);
    chat(alice, '', { clientId: 'x'.repeat(65) });
    expect(await next(alice, 'error')).not.toHaveProperty('clientId');
    chat(alice, 'hola', { clientId: 7 });
    await next(alice, 'message');
    await settle();
    expect(alice.inbox.filter((message) => message.type === 'message_ack')).toEqual([]);
  });

  it('ignora un reintent d’autenticació un cop autenticat', async () => {
    const alice = await connectAs(ALICE);
    sendJson(alice, { type: 'auth', token: token(ALICE) });
    await settle();
    expect(alice.inbox).toEqual([]);
  });

  it('si MongoDB falla, respon INTERNAL_ERROR sense detalls i el servidor continua', async () => {
    const alice = await connectAs(ALICE);
    Interaction.distinct.mockRejectedValueOnce(new Error('Mongo unavailable: mongodb://user:pass@host'));
    chat(alice, 'hola', { clientId: 'k' });
    await expect(next(alice, 'error')).resolves.toEqual({
      type: 'error', code: 'INTERNAL_ERROR', error: CHAT_ERRORS.INTERNAL_ERROR, clientId: 'k',
    });
    expect(console.error).toHaveBeenCalledWith('Temps real: error en difondre un missatge', expect.not.stringContaining('Mongo'));
    chat(alice, 'ara sí');
    await expect(next(alice, 'message')).resolves.toMatchObject({ message: { text: 'ara sí' } });
  });

  it('abans d’autenticar-se, enviar un missatge de xat tanca la connexió (#262)', async () => {
    const ws = new WebSocket(`${rt.url}${REALTIME_PATH}`);
    ws.on('error', () => {});
    rt.clients.push(ws);
    await new Promise((resolve) => ws.once('open', resolve));
    sendJson(ws, { type: 'message', eventId: EVENT, text: 'hola' });
    const code = await new Promise((resolve) => ws.once('close', resolve));
    expect(code).toBe(4001);
    expect(Interaction.distinct).not.toHaveBeenCalled();
  });
});
