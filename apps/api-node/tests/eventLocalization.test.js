import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { textHash } from '../src/domain/eventTranslation.js';

const find = jest.fn();
const findById = jest.fn();
const aggregate = jest.fn();
jest.unstable_mockModule('../src/models/Event.js', () => ({
  default: { find, findById, aggregate, countDocuments: jest.fn().mockResolvedValue(1) },
}));
const { default: app } = await import('../src/app.js');
const Interaction = (await import('../src/models/Interaction.js')).default;
const Session = (await import('../src/models/Session.js')).default;
const User = (await import('../src/models/User.js')).default;
const RecommenderConfig = (await import('../src/models/RecommenderConfig.js')).default;

const SECRET = 'caliu-test-only-secret-with-at-least-32-bytes';
const ID = '64b7f0c2a1b2c3d4e5f60718';
const USER_ID = '64b7f0c2a1b2c3d4e5f60721';
const ORIGINAL = { title: 'Concert de Nadal', description: 'Música en directe', schedule: 'A les 19 h' };
const OUTPUTS = {
  ca: ORIGINAL,
  es: { title: 'Concierto de Navidad', description: 'Música en directo', schedule: 'A las 19 h' },
  en: { title: 'Christmas concert', description: 'Live music', schedule: 'At 19 h' },
};
const DOC = {
  _id: ID, ...ORIGINAL, sourceLanguage: 'ca', sourceHash: 'internal-hash',
  translationJob: { leaseToken: 'internal-token' },
  startDate: new Date('2026-12-20T19:00:00.000Z'),
  endDate: new Date('2026-12-20T21:00:00.000Z'),
  translations: Object.fromEntries(['es', 'en'].map((lang) => [lang, Object.fromEntries(Object.entries(OUTPUTS[lang])
    .map(([field, text]) => [field, { text, sourceHash: textHash(ORIGINAL[field]) }]))])),
};
const paths = ['/events', '/events/search?q=Concert', `/events/${ID}`, '/events/nearby?lat=41.38&lng=2.17'];
const item = (response) => response.body.items?.[0] ?? response.body;
const lean = (value) => ({ lean: () => value });
const originalSecret = process.env.JWT_SECRET;
let token;

beforeEach(() => {
  process.env.JWT_SECRET = SECRET;
  token = jwt.sign({ jti: 'a'.repeat(64) }, SECRET, {
    subject: USER_ID, algorithm: 'HS256', issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
  });
  const query = { sort: () => query, skip: () => query, limit: () => query, lean: async () => [DOC] };
  find.mockReturnValue(query);
  findById.mockReturnValue({ lean: async () => DOC });
  aggregate.mockResolvedValue([{ items: [DOC], total: [{ n: 1 }] }]);
  jest.spyOn(User, 'findById').mockImplementation(() => lean(Promise.resolve({
    _id: USER_ID, preferences: [], proximitatKm: 5,
  })));
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(RecommenderConfig, 'findById').mockReturnValue(lean(Promise.resolve(null)));
  jest.spyOn(Interaction, 'find').mockImplementation(() => ({
    sort: () => ({ populate: () => lean(Promise.resolve([{ eventId: DOC, notificacionsActives: true }])) }),
    populate: () => lean(Promise.resolve([{ eventId: DOC }])),
  }));
  jest.spyOn(Interaction, 'distinct').mockResolvedValue([ID]);
});

afterEach(() => {
  jest.restoreAllMocks();
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});

const auth = (req) => req.auth(token, { type: 'bearer' });

describe.each(paths)('localització HTTP de %s', (path) => {
  test.each(['ca', 'es', 'en'])('retorna els tres camps en %s', async (lang) => {
    const response = await request(app).get(path).query({ lang }).expect(200);
    expect(item(response)).toMatchObject({ id: ID, ...OUTPUTS[lang] });
    expect(response.headers.vary).toContain('Accept-Language');
    for (const field of ['translations', 'sourceHash', 'sourceLanguage', 'translationJob']) expect(item(response)).not.toHaveProperty(field);
  });
  test('Accept-Language amb variants i pesos; lang té prioritat', async () => {
    const response = await request(app).get(path).set('Accept-Language', 'fr,en-GB;q=0.8,es-ES;q=0.9').expect(200);
    expect(item(response).title).toBe(OUTPUTS.es.title);
    const priority = await request(app).get(path).query({ lang: 'ca' }).set('Accept-Language', 'en').expect(200);
    expect(item(priority).title).toBe(ORIGINAL.title);
  });
  test('sense idioma compatible conserva els originals', async () => {
    const response = await request(app).get(path).set('Accept-Language', 'fr').expect(200);
    expect(item(response)).toMatchObject(ORIGINAL);
  });
  test('rebutja lang desconegut o repetit', async () => {
    await request(app).get(path).query({ lang: 'fr' }).expect(400);
    await request(app).get(path).query({ lang: ['ca', 'es'] }).expect(400);
  });
  test('lang=es-ES és invàlid (variants només a Accept-Language)', async () => {
    await request(app).get(path).query({ lang: 'es-ES' }).expect(400);
  });
  test('traducció absent o obsoleta: fallback per camp', async () => {
    const changed = { ...DOC, title: 'Títol canviat', translations: { es: { ...DOC.translations.es, schedule: undefined } } };
    const query = { sort: () => query, skip: () => query, limit: () => query, lean: async () => [changed] };
    find.mockReturnValue(query);
    findById.mockReturnValue({ lean: async () => changed });
    aggregate.mockResolvedValue([{ items: [changed], total: [{ n: 1 }] }]);
    const response = await request(app).get(path).query({ lang: 'es' }).expect(200);
    expect(item(response)).toMatchObject({ title: changed.title, description: OUTPUTS.es.description, schedule: ORIGINAL.schedule });
  });
});

test('llistat amb geolocalització també retorna la traducció', async () => {
  const response = await request(app).get('/events').query({ lat: 41.38, lng: 2.17, lang: 'en' }).expect(200);
  expect(item(response).title).toBe(OUTPUTS.en.title);
});

describe.each([
  ['GET /users/me/favorites', '/users/me/favorites', (body) => body.items[0]],
  ['GET /recommendations', '/recommendations', (body) => body.items[0]],
  ['GET /users/me/calendar', '/users/me/calendar?from=2026-12-01&to=2027-01-01', (body) => body.items[0]],
])('localització HTTP de %s', (_name, path, pick) => {
  beforeEach(() => {
    // /recommendations fa find().populate() (sense sort): preferits buits perquè DOC no quedi exclòs.
    // /favorites fa find().sort().populate() i sí que necessita el DOC.
    jest.spyOn(Interaction, 'find').mockImplementation(() => ({
      sort: () => ({ populate: () => lean(Promise.resolve([{ eventId: DOC, notificacionsActives: true }])) }),
      populate: () => lean(Promise.resolve([])),
      select: () => lean(Promise.resolve([{ eventId: ID, type: 'favorite' }])),
    }));
    find.mockImplementation(() => {
      const chain = {
        sort: () => chain,
        skip: () => chain,
        limit: () => chain,
        select: () => chain,
        lean: async () => [DOC],
      };
      return chain;
    });
  });

  test('lang=en retorna el títol traduït', async () => {
    const response = await auth(request(app).get(path).query({ lang: 'en' })).expect(200);
    expect(pick(response.body).title).toBe(OUTPUTS.en.title);
    expect(response.headers.vary).toContain('Accept-Language');
    for (const field of ['translations', 'sourceHash', 'sourceLanguage', 'translationJob']) {
      expect(pick(response.body)).not.toHaveProperty(field);
    }
  });

  test('sense lang conserva l’original', async () => {
    const response = await auth(request(app).get(path)).expect(200);
    expect(pick(response.body).title).toBe(ORIGINAL.title);
  });

  test('lang=es-ES retorna 400', async () => {
    await auth(request(app).get(path).query({ lang: 'es-ES' })).expect(400);
  });
});
