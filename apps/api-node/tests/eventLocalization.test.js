import { jest } from '@jest/globals';
import request from 'supertest';
import { textHash } from '../src/domain/eventTranslation.js';

const find = jest.fn();
const findById = jest.fn();
const aggregate = jest.fn();
jest.unstable_mockModule('../src/models/Event.js', () => ({
  default: { find, findById, aggregate, countDocuments: jest.fn().mockResolvedValue(1) },
}));
const { default: app } = await import('../src/app.js');
const ID = '64b7f0c2a1b2c3d4e5f60718';
const ORIGINAL = { title: 'Concert de Nadal', description: 'Música en directe', schedule: 'A les 19 h' };
const OUTPUTS = {
  ca: ORIGINAL,
  es: { title: 'Concierto de Navidad', description: 'Música en directo', schedule: 'A las 19 h' },
  en: { title: 'Christmas concert', description: 'Live music', schedule: 'At 19 h' },
};
const DOC = {
  _id: ID, ...ORIGINAL, sourceLanguage: 'ca', sourceHash: 'internal-hash',
  translationJob: { leaseToken: 'internal-token' },
  translations: Object.fromEntries(['es', 'en'].map((lang) => [lang, Object.fromEntries(Object.entries(OUTPUTS[lang])
    .map(([field, text]) => [field, { text, sourceHash: textHash(ORIGINAL[field]) }]))])),
};
const paths = ['/events', '/events/search?q=Concert', `/events/${ID}`];
const item = (response) => response.body.items?.[0] ?? response.body;

beforeEach(() => {
  const query = { sort: () => query, skip: () => query, limit: () => query, lean: async () => [DOC] };
  find.mockReturnValue(query);
  findById.mockReturnValue({ lean: async () => DOC });
  aggregate.mockResolvedValue([{ items: [DOC], total: [{ n: 1 }] }]);
});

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
  test('traducció absent o obsoleta: fallback per camp', async () => {
    const changed = { ...DOC, title: 'Títol canviat', translations: { es: { ...DOC.translations.es, schedule: undefined } } };
    const query = { sort: () => query, skip: () => query, limit: () => query, lean: async () => [changed] };
    find.mockReturnValue(query);
    findById.mockReturnValue({ lean: async () => changed });
    const response = await request(app).get(path).query({ lang: 'es' }).expect(200);
    expect(item(response)).toMatchObject({ title: changed.title, description: OUTPUTS.es.description, schedule: ORIGINAL.schedule });
  });
});

test('llistat amb geolocalització també retorna la traducció', async () => {
  const response = await request(app).get('/events').query({ lat: 41.38, lng: 2.17, lang: 'en' }).expect(200);
  expect(item(response).title).toBe(OUTPUTS.en.title);
});

test('nearby, fora d’abast, continua retornant l’original sense metadades internes', async () => {
  const response = await request(app).get('/events/nearby').query({ lat: 41.38, lng: 2.17, lang: 'en' }).expect(200);
  expect(item(response).title).toBe(ORIGINAL.title);
  expect(item(response)).not.toHaveProperty('translations');
});
