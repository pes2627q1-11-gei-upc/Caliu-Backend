import { jest } from '@jest/globals';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import Event from '../src/models/Event.js';
import Session from '../src/models/Session.js';
import ShareLink from '../src/models/ShareLink.js';
import User from '../src/models/User.js';
import { MAX_SHARE_EVENTS, SHARE_CODE_PATTERN, generateShareCode } from '../src/domain/shareLink.js';
import { SHARE_LINK_LIMIT, shareLinkRateLimiter } from '../src/middlewares/chatRateLimit.js';
import { MAX_CODE_ATTEMPTS } from '../src/services/shareLinks.js';

// #343: tests de l'API dels enllaços compartits (#341, #342) de punta a punta: es crea l'enllaç amb POST i es
// consulta amb GET, sobre una base de dades simulada en memòria (sense MongoDB) que aplica l'índex únic del codi.
// La versió amb MongoDB real és tests/integration/shareLinks.integration.js.
const TEST_ENV = { JWT_SECRET: 'caliu-share-links-api-test-secret-32b!!', JWT_TTL_SECONDS: '3600' };
const URL_ENV = ['PUBLIC_SHARE_BASE_URL', 'PUBLIC_API_URL', 'RENDER_EXTERNAL_URL'];
const savedEnv = Object.fromEntries([...Object.keys(TEST_ENV), ...URL_ENV].map((name) => [name, process.env[name]]));

const ALICE = '64b7f0c2a1b2c3d4e5f60c01';
const BOB = '64b7f0c2a1b2c3d4e5f60c02';
const USERS = {
  [ALICE]: { _id: ALICE, username: 'alicia_secreta', email: 'alicia@example.cat', avatarUrl: 'https://cdn.example/a.jpg', sessionVersion: 0 },
  [BOB]: { _id: BOB, username: 'bob', email: 'bob@example.cat', sessionVersion: 0 },
};
const DAY = 24 * 3600_000;
const oid = (n) => `6710f1c2a1b2c3d4e5f6${n.toString(16).padStart(4, '0')}`;

let events;
let links;
let takenCodes;

const bearer = (userId) => `Bearer ${jwt.sign(
  { jti: randomBytes(32).toString('hex'), sessionVersion: 0 }, TEST_ENV.JWT_SECRET,
  { algorithm: 'HS256', subject: userId, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600 },
)}`;
const create = (eventIds, as = ALICE) => request(app).post('/share-links').set('Authorization', bearer(as)).send({ eventIds });
const resolve = (code) => request(app).get(`/share-links/${code}`);
const addEvent = (id, fields = {}) => {
  events.set(id, {
    _id: new mongoose.Types.ObjectId(id), code: `E-${id}`, title: `Acte ${id.slice(-4)}`, description: 'Descripció',
    startDate: new Date(Date.now() + DAY), endDate: new Date(Date.now() + DAY + 3600_000),
    municipality: 'Lleida', address: '', url: '', images: [], email: 'contacte@example.cat', phone: '973000000',
    ...fields,
  });
};
const project = (doc, fields) => Object.fromEntries(['_id', ...fields.split(' ')].filter((f) => f in doc).map((f) => [f, doc[f]]));

beforeAll(() => Object.assign(process.env, TEST_ENV));
afterAll(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  process.env.PUBLIC_SHARE_BASE_URL = 'https://caliu.example';
  for (const id of Object.keys(USERS)) shareLinkRateLimiter.resetKey(id);
  events = new Map();
  links = [];
  takenCodes = [];
  for (let i = 1; i <= 3; i += 1) addEvent(oid(i));
  jest.spyOn(User, 'findById').mockImplementation((id) => ({ lean: async () => (USERS[id] ? { ...USERS[id] } : null) }));
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(Event, 'distinct').mockImplementation(async (_field, { _id: { $in: ids } }) =>
    ids.filter((id) => events.has(String(id))).map((id) => events.get(String(id))._id));
  jest.spyOn(Event, 'find').mockImplementation(({ _id: { $in: ids } }) => ({
    select: (fields) => ({ lean: async () => ids.map(String).filter((id) => events.has(id)).map((id) => project(events.get(id), fields)) }),
  }));
  // Persistència en memòria amb la validació del model i l'índex únic del codi (E11000 si es repeteix).
  jest.spyOn(ShareLink, 'create').mockImplementation(async (doc) => {
    const link = new ShareLink(doc);
    await link.validate();
    if (takenCodes.includes(link.code) || links.some(({ code }) => code === link.code)) {
      throw Object.assign(new Error('E11000 duplicate key error'), { code: 11000, keyPattern: { code: 1 }, keyValue: { code: link.code } });
    }
    link.createdAt = new Date();
    links.push(link.toObject());
    return link;
  });
  jest.spyOn(ShareLink, 'findOne').mockImplementation(({ code }) => ({
    select: (fields) => ({ lean: async () => { const link = links.find((row) => row.code === code); return link ? project(link, fields) : null; } }),
  }));
});
afterEach(() => jest.restoreAllMocks());

describe('#343 crear i consultar un enllaç de punta a punta', () => {
  it('l’enllaç creat es pot consultar públicament amb el codi de la URL', async () => {
    const created = await create([oid(3), oid(1)]);
    expect(created.status).toBe(201);
    const code = created.body.url.split('/s/')[1];
    expect(code).toBe(created.body.code);

    const res = await resolve(code);
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(code);
    expect(res.body.createdAt).toBe(created.body.createdAt);
    expect(res.body.events.map(({ id, status }) => [id, status])).toEqual([[oid(3), 'upcoming'], [oid(1), 'upcoming']]);
  });

  it('cada enllaç té el seu codi, encara que tinguin els mateixos esdeveniments', async () => {
    const codes = [];
    for (let i = 0; i < 5; i += 1) codes.push((await create([oid(1)])).body.code);
    expect(new Set(codes).size).toBe(5);
    expect(links).toHaveLength(5);
  });

  it('un esdeveniment esborrat després de compartir-lo surt com a missing, i un d’acabat com a past', async () => {
    const { body: { code } } = await create([oid(1), oid(2), oid(3)]);
    events.delete(oid(1));
    events.get(oid(2)).archivedAt = new Date(); // arxivat però allargat per l'agenda: encara no ha acabat
    Object.assign(events.get(oid(3)), { startDate: new Date(Date.now() - 2 * DAY), endDate: new Date(Date.now() - DAY) });

    const { body } = await resolve(code);
    expect(body.events).toEqual([
      { id: oid(1), status: 'missing' },
      expect.objectContaining({ id: oid(2), status: 'upcoming' }),
      expect.objectContaining({ id: oid(3), status: 'past' }),
    ]);
  });

  it('si s’esborren tots els esdeveniments, l’enllaç continua existint amb tots com a missing', async () => {
    const { body: { code } } = await create([oid(2), oid(1)]);
    events.clear();
    const res = await resolve(code);
    expect(res.status).toBe(200);
    expect(res.body.events).toEqual([{ id: oid(2), status: 'missing' }, { id: oid(1), status: 'missing' }]);
  });

  it('un acte que dura uns quants dies és upcoming mentre no s’acaba', async () => {
    addEvent(oid(9), { startDate: new Date(Date.now() - DAY), endDate: new Date(Date.now() + DAY) });
    const { body: { code } } = await create([oid(9)]);
    expect((await resolve(code)).body.events[0].status).toBe('upcoming');
  });

  it('desa el màxim de 50 esdeveniments i els retorna tots en ordre', async () => {
    const ids = Array.from({ length: MAX_SHARE_EVENTS }, (_, i) => oid(100 + i)).reverse();
    for (const id of ids) addEvent(id);
    const created = await create(ids);
    expect(created.status).toBe(201);
    expect(created.body.eventIds).toEqual(ids);
    expect((await resolve(created.body.code)).body.events.map(({ id }) => id)).toEqual(ids);
  });
});

describe('#343 privadesa de la consulta pública (RNF-12)', () => {
  it('no hi surt cap dada de qui l’ha creat ni de contacte de l’esdeveniment', async () => {
    const { body: { code } } = await create([oid(1)]);
    expect(links[0].createdBy.toString()).toBe(ALICE); // es desa internament...
    const res = await resolve(code);
    const text = JSON.stringify(res.body.events); // el codi és aleatori: no es mira
    for (const leak of [ALICE, 'alicia', 'example.cat', 'cdn.example', '973000000', 'createdBy', 'Descripció', '"_id"']) {
      expect(text).not.toContain(leak); // ...però no surt mai
    }
    expect(Object.keys(res.body.events[0]).sort()).toEqual(['endDate', 'id', 'municipality', 'startDate', 'status', 'title']);
  });

  it('respon igual amb sessió o sense: no depèn de qui consulta', async () => {
    const { body: { code } } = await create([oid(1)]);
    const anonymous = await resolve(code);
    const asBob = await resolve(code).set('Authorization', bearer(BOB));
    expect(asBob.status).toBe(200);
    expect(asBob.body).toEqual(anonymous.body);
  });
});

describe('#343 validació de POST /share-links', () => {
  it.each([
    ['null', null],
    ['un text', oid(1)],
    ['un objecte', { 0: oid(1) }],
    ['una llista amb null', [null]],
    ['una llista amb un número', [123]],
    ['una llista amb un ObjectId de 12 caràcters', ['abcdefghijkl']],
    ['una llista amb un id de 25 xifres', [`${oid(1)}0`]],
    ['una llista amb un operador de Mongo', [{ $gt: '' }]],
    ['51 identificadors', Array.from({ length: MAX_SHARE_EVENTS + 1 }, (_, i) => oid(200 + i))],
  ])('respon 400 INVALID_EVENT_IDS si eventIds és %s', async (_case, eventIds) => {
    const res = await create(eventIds);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_EVENT_IDS');
    expect(links).toHaveLength(0);
  });

  it('respon 400 si el cos no és un objecte JSON', async () => {
    const asArray = await request(app).post('/share-links').set('Authorization', bearer(ALICE)).send([oid(1)]);
    expect(asArray.status).toBe(400);
    const broken = await request(app).post('/share-links').set('Authorization', bearer(ALICE))
      .set('Content-Type', 'application/json').send('{"eventIds": [');
    expect(broken.status).toBe(400);
    expect(broken.body).toEqual({ error: 'JSON no vàlid' });
  });

  it('accepta identificadors en majúscules i els desa en minúscules', async () => {
    const res = await create([oid(2).toUpperCase()]);
    expect(res.status).toBe(201);
    expect(res.body.eventIds).toEqual([oid(2)]);
  });

  it('una sessió d’un usuari esborrat no pot crear enllaços', async () => {
    const res = await create([oid(1)], '64b7f0c2a1b2c3d4e5f60cff');
    expect(res.status).toBe(401);
  });
});

describe('#343 codis dels enllaços', () => {
  it('genera codis url-safe sense repeticions en una mostra gran', () => {
    const codes = Array.from({ length: 20000 }, () => generateShareCode());
    expect(codes.every((code) => SHARE_CODE_PATTERN.test(code) && encodeURIComponent(code) === code)).toBe(true);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('si el codi generat ja és d’un altre enllaç, en genera un altre i el desa', async () => {
    const realCreate = ShareLink.create.getMockImplementation();
    let collisions = 0;
    ShareLink.create.mockImplementation(async (doc) => {
      if (collisions < 2) { collisions += 1; takenCodes.push(doc.code); }
      return realCreate(doc);
    });
    const res = await create([oid(1)]);
    expect(res.status).toBe(201);
    expect(ShareLink.create).toHaveBeenCalledTimes(3);
    expect(takenCodes).not.toContain(res.body.code);
    expect(links.map(({ code }) => code)).toEqual([res.body.code]);
  });

  it(`si cap dels ${MAX_CODE_ATTEMPTS} codis és lliure, respon 503 i no desa res`, async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const realCreate = ShareLink.create.getMockImplementation();
    ShareLink.create.mockImplementation(async (doc) => { takenCodes.push(doc.code); return realCreate(doc); });
    const res = await create([oid(1)]);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('SHARE_CODE_UNAVAILABLE');
    expect(links).toHaveLength(0);
  });

  it('els codis distingeixen majúscules i minúscules', async () => {
    const { body: { code } } = await create([oid(1)]);
    const other = code === code.toLowerCase() ? code.toUpperCase() : code.toLowerCase();
    expect((await resolve(other)).status).toBe(other === code ? 200 : 404);
  });

  it.each([
    ['buit, que és la ruta de creació', '', 404],
    ['amb un operador de Mongo', encodeURIComponent('{"$ne":null}'), 404],
    ['massa curt', 'abc', 404],
    ['amb caràcters no permesos', 'abc.def%2Fgh', 404],
  ])('GET amb un codi %s no consulta MongoDB', async (_case, code, status) => {
    const res = await resolve(code);
    expect(res.status).toBe(status);
    expect(ShareLink.findOne).not.toHaveBeenCalled();
  });
});

describe('#343 URL i límit de creació', () => {
  it('sense PUBLIC_SHARE_BASE_URL, la URL usa PUBLIC_API_URL', async () => {
    delete process.env.PUBLIC_SHARE_BASE_URL;
    process.env.PUBLIC_API_URL = 'https://caliu-api.example/';
    const res = await create([oid(1)]);
    expect(res.body.url).toBe(`https://caliu-api.example/s/${res.body.code}`);
  });

  it('el límit és per usuari: quan Alice l’esgota, Bob encara en pot crear', async () => {
    for (let i = 0; i < SHARE_LINK_LIMIT; i += 1) await create([oid(1)]);
    const blocked = await create([oid(1)]);
    expect(blocked.status).toBe(429);
    expect(blocked.headers).toHaveProperty('ratelimit-policy');
    expect((await create([oid(1)], BOB)).status).toBe(201);
    expect(links).toHaveLength(SHARE_LINK_LIMIT + 1);
  });

  it('les peticions rebutjades per validació també compten per al límit', async () => {
    for (let i = 0; i < SHARE_LINK_LIMIT; i += 1) expect((await create([])).status).toBe(400);
    expect((await create([oid(1)])).status).toBe(429);
  });

  it('la consulta pública no té límit per usuari', async () => {
    const { body: { code } } = await create([oid(1)]);
    for (let i = 0; i < SHARE_LINK_LIMIT + 5; i += 1) expect((await resolve(code)).status).toBe(200);
  });
});

describe('#343 contracte OpenAPI', () => {
  it('documenta els dos endpoints amb els codis d’error de l’app', async () => {
    const spec = await readFile(new URL('../../../docs/openapi.yaml', import.meta.url), 'utf8');
    for (const text of ['/share-links:', '/share-links/{code}:', 'INVALID_EVENT_IDS', 'SHARE_LINK_NOT_FOUND',
      'SHARE_CODE_UNAVAILABLE', 'enum: [upcoming, past, missing]']) {
      expect(spec).toContain(text);
    }
  });
});
