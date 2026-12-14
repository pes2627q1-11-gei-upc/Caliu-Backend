import { jest } from '@jest/globals';
import mongoose from 'mongoose';
import request from 'supertest';
import Event from '../../src/models/Event.js';
import app from '../../src/app.js';
import { translatePendingEvents } from '../../src/services/eventTranslations.js';
import { loadTrigger } from '../atlasLoader.js';
import { originalHash } from '../../src/domain/eventTranslation.js';

// Instància efímera local explícita; mai no es llegeixen .env ni MONGO_URI.
const uri = process.env.TEST_MONGO_URI;
if (!uri) throw new Error('Cal TEST_MONGO_URI amb MongoDB local de test');
const destination = new URL(uri);
if (destination.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(destination.hostname)
  || destination.pathname !== '/caliu_event_translations_test' || destination.username || destination.password || destination.search) {
  throw new Error('TEST_MONGO_URI ha d’apuntar a localhost/caliu_event_translations_test sense credencials ni opcions');
}
const NOW = new Date('2026-12-02T04:30:00Z');
let collection;
const raw = {
  code: 'translation-test', title: 'Concert de Nadal', description: 'Música en directe', schedule: 'A les 19 h',
  startDate: new Date('2026-12-03T19:00:00Z'), endDate: new Date('2099-12-31T22:00:00Z'), source: 'ingest',
};
const translated = (texts) => ({ sourceLanguage: 'ca', translations: {
  es: { title: 'Concierto de Navidad', description: texts.description ? 'Música en directo' : '', schedule: texts.schedule ? 'A las 19 h' : '' },
  en: { title: 'Christmas concert', description: texts.description ? 'Live music' : '', schedule: texts.schedule ? 'At 19 h' : '' },
} });
const run = (translator, options = {}) => translatePendingEvents({ collection, translator, wait: async () => {}, now: () => NOW, ...options });
const translator = () => ({ translate: jest.fn(async (texts) => translated(texts)) });
const ingest = async (doc = raw) => {
  const { buildOperation } = loadTrigger({});
  await collection.bulkWrite([buildOperation(doc, NOW)]);
  return collection.findOne({ code: doc.code });
};

beforeAll(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  collection = mongoose.connection.db.collection('esdeveniments');
  await Event.init();
});
beforeEach(async () => { await collection.deleteMany({}); });
afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('upsert real del sync -> job -> traduccions persistides -> HTTP en ca/es/en', async () => {
  const doc = await ingest();
  const client = translator();
  expect(await run(client)).toMatchObject({ translated: 1 });
  const stored = await collection.findOne({ _id: doc._id });
  expect(stored.sourceLanguage).toBe('ca');
  expect(stored.sourceHash).toBe(originalHash(doc));
  expect(stored.title).toBe(raw.title);
  expect(stored.translations.es.title.text).toBe('Concierto de Navidad');
  // El model Mongoose conserva els camps escrits directament pel job natiu.
  expect((await Event.findById(doc._id).lean()).translations.en.title.text).toBe('Christmas concert');
  for (const [lang, title] of [['ca', raw.title], ['es', 'Concierto de Navidad'], ['en', 'Christmas concert']]) {
    const detail = await request(app).get(`/events/${doc._id}`).query({ lang }).expect(200);
    expect(detail.body.title).toBe(title);
    const listing = await request(app).get('/events').query({ lang }).expect(200);
    expect(listing.body.items[0].title).toBe(title);
    const search = await request(app).get('/events/search').query({ q: 'Nadal', lang }).expect(200);
    expect(search.body.items[0].title).toBe(title);
  }
});

test.each(['/events', '/events/search'])('%s troba el títol traduït només en l’idioma resolt', async (path) => {
  const doc = await ingest();
  await run(translator());
  for (const [lang, q] of [['es', 'Navidad'], ['en', 'Christmas']]) {
    const translated = await request(app).get(path).query({ q, lang }).expect(200);
    expect(translated.body.total).toBe(1);
    expect(translated.body.items.map(({ id }) => id)).toEqual([String(doc._id)]);
    for (const language of ['ca', lang === 'es' ? 'en' : 'es']) {
      const original = await request(app).get(path).query({ q, lang: language }).expect(200);
      expect(original.body).toMatchObject({ items: [], total: 0 });
    }
    const header = await request(app).get(path).query({ q }).set('Accept-Language', lang).expect(200);
    expect(header.body.total).toBe(1);
    const missing = await request(app).get(path).query({ q }).expect(200);
    expect(missing.body).toMatchObject({ items: [], total: 0 });
  }
});

test('sync sense canvis no retradueix; canviar text invalida només el fallback del camp', async () => {
  const doc = await ingest();
  const client = translator();
  await run(client);
  await ingest();
  expect(await run(client)).toMatchObject({ translated: 0, requests: 0 });
  await ingest({ ...raw, title: 'Títol nou' });
  const response = await request(app).get(`/events/${doc._id}?lang=es`).expect(200);
  expect(response.body.title).toBe('Títol nou');
  expect(response.body.description).toBe('Música en directo');
  expect(await run(client)).toMatchObject({ translated: 1 });
  expect(client.translate).toHaveBeenCalledTimes(2);
});

test('servei caigut no interfereix amb la importació; es reintenta a la pròxima passada', async () => {
  const doc = await ingest();
  const client = { translate: jest.fn().mockRejectedValue(new Error('offline')) };
  expect(await run(client)).toMatchObject({ failed: 1 });
  expect(await collection.countDocuments({})).toBe(1);
  await ingest({ ...raw, venue: 'Sala Nova' });
  expect((await collection.findOne({ _id: doc._id })).venue).toBe('Sala Nova');
  expect((await request(app).get(`/events/${doc._id}?lang=en`).expect(200)).body.title).toBe(raw.title);
  expect(await run(translator(), { now: () => new Date(NOW.getTime() + 24 * 3600000) })).toMatchObject({ translated: 1 });
});

test('backfill amb lots i límit continua els pendents, també documents històrics', async () => {
  await ingest({ ...raw, code: 'old', endDate: new Date('2020-01-01') });
  await ingest({ ...raw, code: 'new' });
  expect(await run(null, { all: true, dryRun: true, batchSize: 1 })).toMatchObject({ pending: 2, requests: 0 });
  expect(await run(translator(), { all: true, maxRequests: 1, batchSize: 1 })).toMatchObject({ translated: 1, requests: 1 });
  expect(await run(translator(), { all: true, maxRequests: 1 })).toMatchObject({ translated: 1, requests: 1 });
  expect(await collection.countDocuments({ sourceLanguage: 'ca' })).toBe(2);
});

test('deu errors permanents no bloquegen cinc esdeveniments bons en cinc passades diàries', async () => {
  const documents = Array.from({ length: 15 }, (_, index) => ({
    ...raw,
    _id: new mongoose.Types.ObjectId((index + 1).toString(16).padStart(24, '0')),
    code: `fairness-${index}`,
    title: index < 10 ? `Texte français ${index}` : `Concert ${index}`,
  }));
  await collection.insertMany(documents);
  const client = { translate: jest.fn(async (texts) => texts.title.startsWith('Texte français')
    ? { sourceLanguage: 'fr', translations: {} } : translated(texts)) };
  const passes = [];
  for (let day = 0; day < 5; day++) {
    passes.push(await run(client, { maxRequests: 10, now: () => new Date(NOW.getTime() + day * 24 * 3600000) }));
  }
  expect(passes[0]).toMatchObject({ failed: 10, translated: 0 });
  expect(passes[1].translated).toBe(5);
  expect(await collection.countDocuments({ sourceLanguage: 'ca' })).toBe(5);
  expect(passes.every(({ requests }) => requests <= 10)).toBe(true);
  // Després del tercer error, els invàlids deixen lliure el pressupost durant una setmana.
  expect(passes[4]).toMatchObject({ requests: 0, deferred: 10 });
});

test('un canvi d’original reinicia el backoff i un èxit neteja les metadades de reintent', async () => {
  const doc = await ingest();
  await collection.updateOne({ _id: doc._id }, { $set: { translationJob: {
    sourceHash: originalHash(doc), attempts: 3, errorCode: 'INVALID_RESPONSE',
    lastAttemptAt: new Date(NOW.getTime() - 24 * 3600000),
    nextAttemptAt: new Date(NOW.getTime() + 7 * 24 * 3600000),
  } } });
  await ingest({ ...raw, title: 'Text original corregit' });
  const offline = { translate: jest.fn().mockRejectedValue(new Error('offline')) };
  expect(await run(offline)).toMatchObject({ failed: 1, requests: 1, deferred: 0 });
  const failed = await Event.findById(doc._id).lean();
  expect(failed.translationJob).toMatchObject({
    attempts: 1, lastAttemptAt: NOW, sourceHash: originalHash(failed),
    nextAttemptAt: new Date(NOW.getTime() + 3600000),
  });
  expect(await run(translator(), { now: () => new Date(NOW.getTime() + 3600000) }))
    .toMatchObject({ translated: 1 });
  const success = await collection.findOne({ _id: doc._id });
  expect(Object.keys(success.translationJob)).toHaveLength(0);
});

test('canvi concurrent d’original: no publica una traducció obsoleta', async () => {
  const doc = await ingest();
  const client = { translate: async (texts) => {
    await collection.updateOne({ _id: doc._id }, { $set: { title: 'Modificat durant la crida' } });
    return translated(texts);
  } };
  expect(await run(client)).toMatchObject({ stale: 1, translated: 0 });
  const stored = await collection.findOne({ _id: doc._id });
  expect(stored.translations).toBeUndefined();
  expect(stored.translationJob?.leaseToken).toBeUndefined();
});

test('dues execucions solapades no tradueixen el mateix esdeveniment', async () => {
  await ingest();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let started;
  const inFlight = new Promise((resolve) => { started = resolve; });
  const client = { translate: async (texts) => { started(); await gate; return translated(texts); } };
  const first = run(client);
  await inFlight;
  try {
    expect(await run(translator())).toMatchObject({ locked: 1, requests: 0 });
  } finally {
    release();
  }
  expect(await first).toMatchObject({ translated: 1 });
});
