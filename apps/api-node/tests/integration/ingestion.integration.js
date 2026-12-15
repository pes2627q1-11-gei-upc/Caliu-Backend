import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import mongoose from 'mongoose';
import request from 'supertest';
import { jest } from '@jest/globals';
import app from '../../src/app.js';
import Event from '../../src/models/Event.js';
import Interaction from '../../src/models/Interaction.js';
import Session from '../../src/models/Session.js';
import { EVENT_CATEGORIES } from '../../src/domain/eventCategories.js';
import { initializeEventIndexes } from '../../src/config/eventIndexes.js';
import { initializeUserIndexes } from '../../src/config/userIndexes.js';
import { archiveFinishedEvents } from '../../src/jobs/archiveEvents.js';
import { authRateLimitStore } from '../../src/middlewares/authRateLimit.js';
import { loadTrigger } from '../atlasLoader.js';

// #293 (HU #28): end-to-end ingestion with mocked Agenda Cultural data.
// The Atlas trigger (docs/atlas/daily_agenda_sync.js) downloads from a mocked API, saves to real MongoDB
// and the Caliu API serves what was saved. The data are real agenda records (Generalitat
// open data, downloaded on 03/12/2026) trimmed into tests/fixtures/agenda-cultural.json.
// CI runs it with the workflow's MongoDB: if it fails, the PR cannot be merged.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017/caliu_events_integration_test npm run test:ingestion:integration
// Explicit opt-in and restricted target: MONGO_URI is never reused and .env is never read.
const uri = process.env.TEST_MONGO_URI;
if (!uri) throw new Error('Cal TEST_MONGO_URI amb una instància MongoDB efímera de test');
const destination = new URL(uri);
if (destination.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(destination.hostname)
  || destination.pathname !== '/caliu_events_integration_test' || destination.username || destination.password
  || destination.search) {
  throw new Error('TEST_MONGO_URI ha d’apuntar a localhost/caliu_events_integration_test sense credencials ni opcions');
}

const AGENDA = JSON.parse(fs.readFileSync(new URL('../fixtures/agenda-cultural.json', import.meta.url), 'utf8'));
const raw = (code) => AGENDA.find((item) => item.codi === code);

// First cron tick (04:00 UTC) of the day the data was downloaded, and the next day's one.
const DAY1 = new Date('2026-12-03T04:00:00Z');
const DAY2 = new Date('2026-12-04T04:00:00Z');
const VALID_CODES = [
  '20260605033', '2026102900032', '2026111200036', '2026120300009', '2026110400054', '2026112500047',
  '2026100800007', '2026111800014', '2026111900002', '2026112400010',
];

// Those that do not end on 03/12 (the other four end that day at 23:59 Barcelona time).
const STILL_ACTIVE_ON_DAY2 = [
  '2026100800007', '2026110400054', '2026111800014', '2026111900002', '2026112400010', '2026112500047',
];

// Only the clock (Date) is mocked: the MongoDB driver timers are still real.
const setNow = (date) => jest.useFakeTimers({
  now: date,
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate',
    'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
});

// The mocked open data API: each request gets the next response in the queue.
// A response is a list of items, { status, headers } or { text } (body as is).
function agendaApi(responses) {
  const queue = [...responses];
  const urls = [];
  const http = {
    get: async ({ url }) => {
      urls.push(url);
      const next = queue.shift() ?? [];
      if (Array.isArray(next)) return { statusCode: 200, headers: {}, body: { text: () => JSON.stringify(next) } };
      return { statusCode: next.status ?? 200, headers: next.headers ?? {}, body: { text: () => next.text ?? '' } };
    },
  };
  return { http, urls };
}

// The trigger as it is pasted into Atlas, with the `Caliu` service pointing to the test DB.
function sync(responses, options) {
  const api = agendaApi(responses);
  const { db } = mongoose.connection;
  const trigger = loadTrigger({
    services: { get: (name) => (name === 'Caliu' ? { db: () => ({ collection: (c) => db.collection(c) }) } : null) },
    http: api.http,
  });
  return trigger.run(options).then((result) => ({ result, urls: api.urls }));
}

const syncState = () => mongoose.connection.db.collection('estatSincronitzacio').findOne({ _id: 'daily_agenda_sync' });
const byText = (a, b) => a.localeCompare(b);
const codes = (items) => items.map((e) => e.code).sort(byText);
const listEvents = async (query = {}) => (await request(app).get('/events').query({ limit: 100, ...query }).expect(200)).body;
const eventByCode = (code) => Event.findOne({ code }).lean();

const TERMS = 'test-v1';
const savedEnv = { JWT_SECRET: process.env.JWT_SECRET, TERMS_VERSION: process.env.TERMS_VERSION };
beforeAll(async () => {
  process.env.JWT_SECRET = 'caliu-ingestion-integration-test-secret-32b';
  process.env.TERMS_VERSION = TERMS;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
}, 15000);
beforeEach(async () => {
  await mongoose.connection.db.dropDatabase();
  await initializeEventIndexes();
  await initializeUserIndexes();
  await Promise.all([Interaction.init(), Session.init()]);
  authRateLimitStore.resetAll();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  setNow(DAY1);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});
afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('#293 ingesta amb dades simulades de l’Agenda Cultural', () => {
  it('desa els registres vàlids amb la forma del model i en descarta la resta', async () => {
    const { result, urls } = await sync([AGENDA]);

    expect(result).toEqual({
      status: 'success', intents: 1, llegits: AGENDA.length, esdeveniments_processats: VALID_CODES.length,
      nous_inserits: VALID_CODES.length, actualitzats: 0,
      saltats: { codi_duplicat: 1, fora_de_catalunya: 1, sense_coordenades: 1 },
    });
    // A single page (fewer than 1,000 items), with today's date window.
    expect(urls).toHaveLength(1);
    expect(decodeURIComponent(urls[0])).toContain("data_fi>='2026-12-03'");

    const stored = await Event.find().lean();
    expect(codes(stored)).toEqual([...VALID_CODES].sort(byText));
    for (const doc of stored) {
      // What the trigger writes is a valid Event for Mongoose, with no fields outside the schema.
      expect(Event.hydrate(doc).validateSync()).toBeUndefined();
      expect(Object.keys(doc).filter((key) => !Event.schema.path(key) && key !== '__v')).toEqual([]);
      expect(doc).toMatchObject({ source: 'ingest', createdAt: DAY1, updatedAt: DAY1 });
      expect(doc.endDate.getTime()).toBeGreaterThanOrEqual(doc.startDate.getTime());
      expect(doc.categories.every((category) => EVENT_CATEGORIES.includes(category))).toBe(true);
    }
    // The code repeated in the download is saved only once, with the last version.
    const repeated = AGENDA.filter((item) => item.codi === '20260605033').at(-1);
    expect((await eventByCode('20260605033')).location.coordinates)
      .toEqual([Number(repeated.longitud), Number(repeated.latitud)].map((n) => Math.round(n * 1e6) / 1e6));
    expect(await syncState()).toMatchObject({ status: 'success', day: '2026-12-03', attempts: 1 });
  });

  it('l’API serveix el catàleg ingerit: llistat, detall, filtres, cerca i proximitat', async () => {
    await sync([AGENDA]);

    const all = await listEvents();
    expect(all.total).toBe(VALID_CODES.length);
    expect(codes(all.items)).toEqual([...VALID_CODES].sort(byText));
    const starts = all.items.map((e) => e.startDate);
    expect(starts).toEqual([...starts].sort(byText));

    // Detail: what was normalized from the source reaches the app unchanged.
    const migas = all.items.find((e) => e.code === '2026120300009');
    const detail = (await request(app).get(`/events/${migas.id}`).expect(200)).body;
    expect(detail).toMatchObject({
      id: migas.id, title: 'Las Migas', municipality: 'Barcelona', comarca: 'Barcelonès',
      startDate: '2026-12-02T23:00:00.000Z', endDate: '2026-12-03T22:59:59.000Z',
      location: { type: 'Point', coordinates: [2.175313, 41.387575] },
    });
    expect(detail.price).toBeGreaterThan(0);
    expect(detail.images.every((url) => url.startsWith('https://agenda.cultura.gencat.cat/'))).toBe(true);
    expect(detail).not.toHaveProperty('_id');

    // App filters over the ingested data.
    const free = codes((await listEvents({ price: 'free' })).items);
    expect(free).toEqual(['2026100800007', '2026110400054', '2026112500047']);
    expect(codes((await listEvents({ price: 'paid' })).items)).not.toContain('2026111900002'); // unknown price
    expect(codes((await listEvents({ comarca: 'Gironès' })).items)).toEqual(['2026111200036']);
    expect(codes((await listEvents({ municipi: 'lleida' })).items)).toEqual(['2026100800007']);
    expect(codes((await listEvents({ q: 'migas' })).items)).toEqual(['2026120300009']);
    expect(codes((await listEvents({ from: '2026-12-10T00:00:00+01:00' })).items)).toEqual(['2026112400010']);
    const music = (await listEvents({ category: 'Música' })).items;
    expect(music.length).toBeGreaterThan(0);
    expect(music.every((e) => e.categories.includes('Música'))).toBe(true);

    // Proximity: within 5 km of Plaça de Catalunya there are only the Barcelona events, nearest first.
    const nearby = (await request(app).get('/events/nearby')
      .query({ lat: 41.387, lng: 2.170, radiusKm: 5 }).expect(200)).body;
    expect(codes(nearby.items)).toEqual(['20260605033', '2026112400010', '2026120300009']);
    const distances = nearby.items.map((e) => e.distanceMeters);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));

    const { locations } = (await request(app).get('/events/locations').expect(200)).body;
    expect(locations).toEqual(expect.arrayContaining([
      { comarca: 'Segrià', municipality: 'Lleida' }, { comarca: 'Tarragonès', municipality: 'Salou' },
    ]));
  });

  it('els registres invàlids no arriben a l’API', async () => {
    const base = raw('2026112400010');
    const invalid = [
      { ...base, codi: '2026 12/01' },
      { ...base, codi: '2099000001', data_inici: '0203-12-10T00:00:00.000' },
      { ...base, codi: '2099000002', data_fi: '2026-12-01T00:00:00.000' },
      { ...base, codi: '2099000003', data_inici: 'demà' },
      { ...base, codi: '2099000004', latitud: '', longitud: '' },
      { ...base, codi: '' },
    ];
    const { result } = await sync([invalid]);

    expect(result).toMatchObject({
      status: 'no_data', llegits: invalid.length,
      saltats: {
        codi_invalid: 1, data_inici_incoherent: 1, data_fi_anterior_a_inici: 1, sense_data_inici: 1,
        sense_coordenades: 1, sense_codi: 1,
      },
    });
    expect(await Event.countDocuments()).toBe(0);
    expect((await listEvents()).total).toBe(0);
  });

  it('una nova sincronització actualitza el mateix document sense trencar els preferits', async () => {
    await sync([AGENDA]);
    const credentials = { email: 'qa@example.cat', password: `qa-${randomUUID()}` }; // one-time password
    let { token } = (await request(app).post('/auth/register').send({ username: 'qa_ingesta', ...credentials, acceptedTermsVersion: TERMS }).expect(201)).body;
    const auth = (req) => req.auth(token, { type: 'bearer' });
    const expo = await eventByCode('2026100800007');
    const migas = await eventByCode('2026120300009');
    await auth(request(app).post('/users/me/favorites')).send({ eventId: String(expo._id) }).expect(204);
    await auth(request(app).put(`/events/${migas._id}/going`)).expect(204);

    // The next day the source no longer returns the events that ended yesterday, extends the exhibition with a new
    // title and removes a concert's price.
    setNow(DAY2);
    const changes = {
      '2026100800007': { denominaci: 'Exposició "Memòria administrada" (prorrogada)', data_fi: '2027-01-10T00:00:00.000' },
      '2026111800014': { entrades: 'Consultar condicions' },
    };
    const nextDay = AGENDA
      .filter((item) => item.data_fi >= '2026-12-04')
      .map((item) => ({ ...item, ...changes[item.codi] }));
    const { result } = await sync([nextDay]);
    expect(result).toMatchObject({ status: 'success', nous_inserits: 0, actualitzats: STILL_ACTIVE_ON_DAY2.length });
    expect(await archiveFinishedEvents()).toEqual({ archived: VALID_CODES.length - STILL_ACTIVE_ON_DAY2.length, restored: 0 });

    // The user signs in again the next day (yesterday's session has expired).
    ({ token } = (await request(app).post('/auth/login').send(credentials).expect(200)).body);

    // Same _id and createdAt: favorites and attendances still point to the document.
    const updated = await eventByCode('2026100800007');
    expect(updated).toMatchObject({ _id: expo._id, createdAt: DAY1, updatedAt: DAY2 });
    expect(updated.endDate.toISOString()).toBe('2027-01-10T22:59:59.000Z');
    // A price that disappears from the source is removed: the old one is not kept.
    const concert = await eventByCode('2026111800014');
    expect(concert).not.toHaveProperty('price');
    expect(codes((await listEvents({ price: 'paid' })).items)).not.toContain('2026111800014');
    const favorites = (await auth(request(app).get('/users/me/favorites')).expect(200)).body.items;
    expect(favorites).toEqual([expect.objectContaining({
      id: String(expo._id), title: 'Exposició "Memòria administrada" (prorrogada)', isFavorite: true,
    })]);

    // Ended events leave the catalog but can be queried by their id and keep the «Hi aniré».
    expect(codes((await listEvents()).items)).not.toContain('2026120300009');
    expect((await request(app).get(`/events/${migas._id}`).expect(200)).body.title).toBe('Las Migas');
    expect((await auth(request(app).get(`/events/${migas._id}/going`)).expect(200)).body).toEqual({ going: true });
    expect(await Event.countDocuments()).toBe(VALID_CODES.length);
  });

  it('si l’agenda està saturada no es toca el catàleg i el reintent el posa al dia', async () => {
    await sync([AGENDA]);
    const before = await Event.find().sort({ code: 1 }).lean();

    setNow(DAY2);
    const { result } = await sync([{ status: 503, headers: { 'Retry-After': ['3600'] } }]);
    expect(result).toMatchObject({ status: 'retry_scheduled', intents: 1, proper_intent: '2026-12-04T05:00:00.000Z' });
    expect(await Event.find().sort({ code: 1 }).lean()).toEqual(before);
    // The app still sees yesterday's events that have not ended yet.
    expect(codes((await listEvents()).items)).toEqual(STILL_ACTIVE_ON_DAY2);

    // At the 04:30 tick it is not due yet; at the 05:00 one it is retried and it responds.
    setNow(new Date('2026-12-04T04:30:00Z'));
    expect((await sync([AGENDA])).result).toMatchObject({ status: 'waiting' });
    setNow(new Date('2026-12-04T05:00:00Z'));
    const retry = await sync([AGENDA]);
    expect(retry.result).toMatchObject({ status: 'success', intents: 2, nous_inserits: 0 });
    expect(await syncState()).toMatchObject({ status: 'success', day: '2026-12-04', attempts: 2 });

    // #280: every run that called the API is recorded in the history; the 04:30 tick, which did nothing, is not.
    const { historial, ultimaExecucio } = await syncState();
    expect(historial.map((run) => [run.dia, run.resultat, run.errors])).toEqual([
      ['2026-12-03', 'success', 0], ['2026-12-04', 'retry_scheduled', 1], ['2026-12-04', 'success', 0],
    ]);
    expect(historial[1]).toMatchObject({
      peticions: 1, proper_intent: new Date('2026-12-04T05:00:00Z'),
      detall_errors: [{ tipus: 'saturacio', pagina: 1, estat_http: 503, accio: 'Retry-After de 3600 s: no s\'espera ara.' }],
    });
    expect(ultimaExecucio).toEqual(historial[2]);
  });

  it('#280: el resum de cada execució es desa i l\'historial guarda les 30 últimes', async () => {
    const page = [raw('2026112400010')];
    for (let i = 0; i < 32; i += 1) {
      await sync([page], { force: true });
    }
    const { historial, ultimaExecucio } = await syncState();

    expect(historial).toHaveLength(30);
    expect(historial.map((run) => run.intent)).toEqual(Array.from({ length: 30 }, (_, i) => i + 3));
    expect(ultimaExecucio).toMatchObject({ intent: 32, forcada: true, resultat: 'success', processats: 1, errors: 0 });
  });

  it('si una pàgina arriba trencada no es desa res a mitges', async () => {
    // First page full (1,000 items) and the second one with truncated JSON.
    const template = raw('2026112400010');
    const fullPage = Array.from({ length: 1000 }, (_, i) => ({ ...template, codi: `20991${String(i).padStart(5, '0')}` }));
    await expect(sync([fullPage, { text: '[{"codi": "2026' }])).rejects.toThrow("Error llegint el JSON de l'API.");

    expect(await Event.countDocuments()).toBe(0);
    expect(await syncState()).toMatchObject({ status: 'failed', lastError: "Error llegint el JSON de l'API." });
    expect((await listEvents()).total).toBe(0);
  });
});
