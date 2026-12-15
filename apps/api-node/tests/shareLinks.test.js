import { jest } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import Event from '../src/models/Event.js';
import Session from '../src/models/Session.js';
import ShareLink from '../src/models/ShareLink.js';
import User from '../src/models/User.js';
import {
  MAX_SHARE_EVENTS, SHARE_CODE_LENGTH, generateShareCode, parseShareEventIds, shareLinkToApi, shareLinkUrl,
} from '../src/domain/shareLink.js';
import { SHARE_LINK_LIMIT, shareLinkRateLimiter } from '../src/middlewares/chatRateLimit.js';
import { MAX_CODE_ATTEMPTS, createShareLink } from '../src/services/shareLinks.js';

// #341: model i POST /share-links. Models simulats, cap MongoDB.
const TEST_ENV = {
  JWT_SECRET: 'caliu-share-links-test-secret-32-bytes!!',
  JWT_TTL_SECONDS: '3600',
  PUBLIC_SHARE_BASE_URL: 'https://caliu.example/',
};
const savedEnv = Object.fromEntries(Object.keys(TEST_ENV).map((name) => [name, process.env[name]]));

const ALICE = '64b7f0c2a1b2c3d4e5f60901';
const EVENT_A = '6710f1c2a1b2c3d4e5f60a01';
const EVENT_B = '6710f1c2a1b2c3d4e5f60a02';
const GONE = '6710f1c2a1b2c3d4e5f60aff';
const USER = { _id: ALICE, username: 'Alice', email: 'alice@example.cat', sessionVersion: 0 };
const CODE = /^[A-Za-z0-9_-]{10}$/;

let saved;
let existing;

const bearer = (userId) => `Bearer ${jwt.sign(
  { jti: randomBytes(32).toString('hex'), sessionVersion: 0 }, TEST_ENV.JWT_SECRET,
  { algorithm: 'HS256', subject: userId, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600 },
)}`;
const post = (body, { as = ALICE } = {}) => {
  const req = request(app).post('/share-links');
  return (as ? req.set('Authorization', bearer(as)) : req).send(body);
};
const duplicateKey = (keyPattern) => Object.assign(new Error('E11000 duplicate key'), { code: 11000, keyPattern });

beforeAll(() => Object.assign(process.env, TEST_ENV));
afterAll(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  shareLinkRateLimiter.resetKey(ALICE);
  saved = [];
  existing = new Set([EVENT_A, EVENT_B]);
  jest.spyOn(User, 'findById').mockImplementation((id) => ({ lean: async () => (id === ALICE ? { ...USER } : null) }));
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(Event, 'distinct').mockImplementation(async (_field, { _id: { $in: ids } }) =>
    ids.filter((id) => existing.has(String(id))));
  jest.spyOn(ShareLink, 'create').mockImplementation(async (doc) => {
    const link = { ...doc, createdAt: new Date('2026-12-07T10:00:00Z') };
    saved.push(link);
    return link;
  });
});
afterEach(() => jest.restoreAllMocks());

describe('#341 domini dels enllaços compartits', () => {
  it('accepta d’1 a 50 identificadors i els retorna en minúscules i en el mateix ordre', () => {
    expect(parseShareEventIds([EVENT_B, EVENT_A.toUpperCase()])).toEqual([EVENT_B, EVENT_A]);
    const fifty = Array.from({ length: MAX_SHARE_EVENTS }, (_, i) => i.toString(16).padStart(24, '0'));
    expect(parseShareEventIds(fifty)).toEqual(fifty);
  });

  it.each([
    ['no és una llista', EVENT_A],
    ['és buida', []],
    ['en té més de 50', Array.from({ length: MAX_SHARE_EVENTS + 1 }, (_, i) => i.toString(16).padStart(24, '0'))],
    ['té un identificador mal format', [EVENT_A, 'abc']],
    ['té un valor que no és text', [EVENT_A, 42]],
    ['té un objecte (injecció)', [{ $ne: null }]],
    ['té repetits, encara que canviïn les majúscules', [EVENT_A, EVENT_A.toUpperCase()]],
  ])('rebutja la llista si %s', (_case, value) => {
    expect(parseShareEventIds(value)).toBeNull();
  });

  it('genera codis base64url de 10 caràcters a partir de l’atzar', () => {
    expect(generateShareCode()).toMatch(CODE);
    expect(generateShareCode(() => Buffer.alloc(8, 0xff))).toBe('__________');
    expect(SHARE_CODE_LENGTH).toBe(10);
  });

  it('construeix la URL amb PUBLIC_SHARE_BASE_URL i, si no n’hi ha, amb la de l’API', () => {
    expect(shareLinkUrl('abc', { PUBLIC_SHARE_BASE_URL: 'https://caliu.example//', PUBLIC_API_URL: 'https://api.example' }))
      .toBe('https://caliu.example/s/abc');
    expect(shareLinkUrl('abc', { PUBLIC_API_URL: 'https://api.example/' })).toBe('https://api.example/s/abc');
    expect(shareLinkUrl('abc', { RENDER_EXTERNAL_URL: 'https://render.example' })).toBe('https://render.example/s/abc');
    expect(shareLinkUrl('abc', {})).toBe('http://localhost:3000/s/abc');
    expect(shareLinkUrl('abc')).toBe('https://caliu.example/s/abc');
  });

  it('la resposta de creació no inclou qui ha creat l’enllaç', () => {
    const createdAt = new Date();
    expect(shareLinkToApi({ code: 'abc', eventIds: [EVENT_A], createdBy: ALICE, createdAt }, {}))
      .toEqual({ code: 'abc', url: 'http://localhost:3000/s/abc', eventIds: [EVENT_A], createdAt });
  });
});

describe('#341 model ShareLink', () => {
  const valid = { code: 'Ab3_-xYz09', eventIds: [EVENT_A], createdBy: ALICE };

  it('desa a la col·lecció `enllacosCompartits` amb un índex únic pel codi', () => {
    expect(ShareLink.collection.name).toBe('enllacosCompartits');
    expect(ShareLink.schema.indexes()).toContainEqual([{ code: 1 }, expect.objectContaining({ unique: true })]);
  });

  it('valida un enllaç correcte, també sense creador', () => {
    expect(new ShareLink(valid).validateSync()).toBeUndefined();
    expect(new ShareLink({ ...valid, createdBy: undefined }).validateSync()).toBeUndefined();
  });

  it.each([
    ['sense codi', { code: undefined }, 'code'],
    ['amb un codi mal format', { code: 'massa/curt' }, 'code'],
    ['sense esdeveniments', { eventIds: [] }, 'eventIds'],
    ['amb massa esdeveniments', { eventIds: Array(MAX_SHARE_EVENTS + 1).fill(EVENT_A) }, 'eventIds'],
  ])('rebutja un enllaç %s', (_case, change, field) => {
    expect(new ShareLink({ ...valid, ...change }).validateSync().errors).toHaveProperty(field);
  });
});

describe('#341 servei createShareLink', () => {
  it('reintenta amb un altre codi si el generat ja existeix', async () => {
    ShareLink.create.mockRejectedValueOnce(duplicateKey({ code: 1 }));
    const codes = ['primercodi', 'segoncodi0'];
    const link = await createShareLink([EVENT_A], ALICE, () => codes.shift());
    expect(link.code).toBe('segoncodi0');
    expect(ShareLink.create).toHaveBeenCalledTimes(2);
  });

  it(`respon 503 SHARE_CODE_UNAVAILABLE després de ${MAX_CODE_ATTEMPTS} col·lisions`, async () => {
    ShareLink.create.mockRejectedValue(duplicateKey({ code: 1 }));
    await expect(createShareLink([EVENT_A], ALICE)).rejects.toMatchObject({ status: 503, errorCode: 'SHARE_CODE_UNAVAILABLE' });
    expect(ShareLink.create).toHaveBeenCalledTimes(MAX_CODE_ATTEMPTS);
  });

  it('no reintenta altres errors de la base de dades', async () => {
    const error = duplicateKey({ other: 1 });
    ShareLink.create.mockRejectedValue(error);
    await expect(createShareLink([EVENT_A], ALICE)).rejects.toBe(error);
    const unknownKey = duplicateKey(undefined);
    ShareLink.create.mockRejectedValue(unknownKey);
    await expect(createShareLink([EVENT_A], ALICE)).rejects.toBe(unknownKey);
    ShareLink.create.mockRejectedValue(new Error('down'));
    await expect(createShareLink([EVENT_A], ALICE)).rejects.toThrow('down');
    expect(ShareLink.create).toHaveBeenCalledTimes(3);
  });

  it('reconeix la col·lisió pel keyValue si el driver no informa keyPattern', async () => {
    ShareLink.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000, keyValue: { code: 'x' } }));
    await expect(createShareLink([EVENT_A], ALICE)).resolves.toMatchObject({ eventIds: [EVENT_A] });
  });
});

describe('#341 POST /share-links', () => {
  it('crea l’enllaç i respon 201 amb el codi, la URL i els esdeveniments', async () => {
    const res = await post({ eventIds: [EVENT_B, EVENT_A] });
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      code: expect.stringMatching(CODE),
      url: `https://caliu.example/s/${res.body.code}`,
      eventIds: [EVENT_B, EVENT_A],
      createdAt: '2026-12-07T10:00:00.000Z',
    });
    expect(saved).toEqual([expect.objectContaining({ code: res.body.code, eventIds: [EVENT_B, EVENT_A], createdBy: ALICE })]);
    expect(JSON.stringify(res.body)).not.toMatch(/alice|createdBy/i);
  });

  it('descarta els esdeveniments que no existeixen i manté l’ordre de la resta', async () => {
    const res = await post({ eventIds: [GONE, EVENT_B, EVENT_A.toUpperCase()] });
    expect(res.status).toBe(201);
    expect(res.body.eventIds).toEqual([EVENT_B, EVENT_A]);
  });

  it('respon 404 si no existeix cap dels esdeveniments', async () => {
    const res = await post({ eventIds: [GONE] });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Cap dels esdeveniments existeix', code: 'EVENTS_NOT_FOUND' });
    expect(ShareLink.create).not.toHaveBeenCalled();
  });

  it.each([
    ['sense eventIds', {}],
    ['amb una llista buida', { eventIds: [] }],
    ['amb un identificador no vàlid', { eventIds: ['no-és-un-id'] }],
    ['amb identificadors repetits', { eventIds: [EVENT_A, EVENT_A] }],
  ])('respon 400 INVALID_EVENT_IDS %s', async (_case, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_EVENT_IDS');
    expect(Event.distinct).not.toHaveBeenCalled();
  });

  it('respon 400 si el cos té camps que no toquen', async () => {
    const res = await post({ eventIds: [EVENT_A], createdBy: '64b7f0c2a1b2c3d4e5f60999' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Camps de la petició no vàlids');
  });

  it('respon 401 sense sessió', async () => {
    const res = await post({ eventIds: [EVENT_A] }, { as: null });
    expect(res.status).toBe(401);
    expect(ShareLink.create).not.toHaveBeenCalled();
  });

  it(`limita a ${SHARE_LINK_LIMIT} enllaços per minut i usuari (429 RATE_LIMITED)`, async () => {
    for (let i = 0; i < SHARE_LINK_LIMIT; i += 1) expect((await post({ eventIds: [EVENT_A] })).status).toBe(201);
    const res = await post({ eventIds: [EVENT_A] });
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'Has creat massa enllaços en poc temps; torna-ho a provar més tard', code: 'RATE_LIMITED' });
  });

  it('respon 503 amb codi propi si no troba cap codi lliure', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    ShareLink.create.mockRejectedValue(duplicateKey({ code: 1 }));
    const res = await post({ eventIds: [EVENT_A] });
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: "No s'ha pogut generar l'enllaç; torna-ho a provar", code: 'SHARE_CODE_UNAVAILABLE' });
  });
});
