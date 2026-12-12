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

// #293 (HU #28): la ingesta de punta a punta amb dades simulades de l'Agenda Cultural.
// El trigger d'Atlas (docs/atlas/daily_agenda_sync.js) descarrega d'una API simulada, desa a MongoDB real
// i l'API de Caliu serveix el que s'ha desat. Les dades són registres reals de l'agenda (dades obertes de la
// Generalitat, descarregats el 03/12/2026) retallats a tests/fixtures/agenda-cultural.json.
// La CI ho executa amb el MongoDB del workflow: si falla, la PR no es pot fusionar.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017/caliu_events_integration_test npm run test:ingestion:integration
// Opt-in explícit i destí restringit: mai es reutilitza MONGO_URI ni es llegeix .env.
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

// Primer tick del cron (04:00 UTC) del dia en què es van descarregar les dades, i el de l'endemà.
const DAY1 = new Date('2026-12-03T04:00:00Z');
const DAY2 = new Date('2026-12-04T04:00:00Z');
const VALID_CODES = [
  '20260605033', '2026102900032', '2026111200036', '2026120300009', '2026110400054', '2026112500047',
  '2026100800007', '2026111800014', '2026111900002', '2026112400010',
];

// Els que no acaben el 03/12 (els altres quatre acaben aquell dia a les 23:59 de Barcelona).
const STILL_ACTIVE_ON_DAY2 = [
  '2026100800007', '2026110400054', '2026111800014', '2026111900002', '2026112400010', '2026112500047',
];

// Només es simula el rellotge (Date): els temporitzadors del driver de MongoDB continuen sent reals.
const setNow = (date) => jest.useFakeTimers({
  now: date,
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate',
    'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
});

// L'API de dades obertes simulada: cada petició rep la resposta següent de la cua.
// Una resposta és una llista d'elements, { status, headers } o { text } (cos tal qual).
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

// El trigger tal com s'enganxa a Atlas, amb el servei `Caliu` apuntant a la BD de test.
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
    // Una sola pàgina (menys de 1.000 elements), amb la finestra de dates d'avui.
    expect(urls).toHaveLength(1);
    expect(decodeURIComponent(urls[0])).toContain("data_fi>='2026-12-03'");

    const stored = await Event.find().lean();
    expect(codes(stored)).toEqual([...VALID_CODES].sort(byText));
    for (const doc of stored) {
      // El que escriu el trigger és un Event vàlid per a Mongoose, sense camps fora de l'esquema.
      expect(Event.hydrate(doc).validateSync()).toBeUndefined();
      expect(Object.keys(doc).filter((key) => !Event.schema.path(key) && key !== '__v')).toEqual([]);
      expect(doc).toMatchObject({ source: 'ingest', createdAt: DAY1, updatedAt: DAY1 });
      expect(doc.endDate.getTime()).toBeGreaterThanOrEqual(doc.startDate.getTime());
      expect(doc.categories.every((category) => EVENT_CATEGORIES.includes(category))).toBe(true);
    }
    // El codi repetit a la descàrrega es desa un sol cop, amb l'última versió.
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

    // Detall: el que s'ha normalitzat de la font arriba igual a l'app.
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

    // Filtres de l'app sobre les dades ingerides.
    const free = codes((await listEvents({ price: 'free' })).items);
    expect(free).toEqual(['2026100800007', '2026110400054', '2026112500047']);
    expect(codes((await listEvents({ price: 'paid' })).items)).not.toContain('2026111900002'); // preu desconegut
    expect(codes((await listEvents({ comarca: 'Gironès' })).items)).toEqual(['2026111200036']);
    expect(codes((await listEvents({ municipi: 'lleida' })).items)).toEqual(['2026100800007']);
    expect(codes((await listEvents({ q: 'migas' })).items)).toEqual(['2026120300009']);
    expect(codes((await listEvents({ from: '2026-12-10T00:00:00+01:00' })).items)).toEqual(['2026112400010']);
    const music = (await listEvents({ category: 'Música' })).items;
    expect(music.length).toBeGreaterThan(0);
    expect(music.every((e) => e.categories.includes('Música'))).toBe(true);

    // Proximitat: a 5 km de plaça de Catalunya només hi ha els actes de Barcelona, del més proper al més llunyà.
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
    const credentials = { email: 'qa@example.cat', password: `qa-${randomUUID()}` }; // contrasenya d'un sol ús
    let { token } = (await request(app).post('/auth/register').send({ username: 'qa_ingesta', ...credentials, acceptedTermsVersion: TERMS }).expect(201)).body;
    const auth = (req) => req.auth(token, { type: 'bearer' });
    const expo = await eventByCode('2026100800007');
    const migas = await eventByCode('2026120300009');
    await auth(request(app).post('/users/me/favorites')).send({ eventId: String(expo._id) }).expect(204);
    await auth(request(app).put(`/events/${migas._id}/going`)).expect(204);

    // L'endemà la font ja no retorna els actes acabats ahir, allarga l'exposició amb un títol nou
    // i treu el preu d'un concert.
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

    // L'usuari torna a entrar l'endemà (la sessió d'ahir ja ha caducat).
    ({ token } = (await request(app).post('/auth/login').send(credentials).expect(200)).body);

    // Mateix _id i createdAt: els preferits i les assistències continuen apuntant al document.
    const updated = await eventByCode('2026100800007');
    expect(updated).toMatchObject({ _id: expo._id, createdAt: DAY1, updatedAt: DAY2 });
    expect(updated.endDate.toISOString()).toBe('2027-01-10T22:59:59.000Z');
    // Un preu que desapareix de la font es treu: no es queda l'antic.
    const concert = await eventByCode('2026111800014');
    expect(concert).not.toHaveProperty('price');
    expect(codes((await listEvents({ price: 'paid' })).items)).not.toContain('2026111800014');
    const favorites = (await auth(request(app).get('/users/me/favorites')).expect(200)).body.items;
    expect(favorites).toEqual([expect.objectContaining({
      id: String(expo._id), title: 'Exposició "Memòria administrada" (prorrogada)', isFavorite: true,
    })]);

    // Els actes acabats surten del catàleg però es poden consultar pel seu id i conserven l'«Hi aniré».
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
    // L'app continua veient els actes d'ahir que encara no han acabat.
    expect(codes((await listEvents()).items)).toEqual(STILL_ACTIVE_ON_DAY2);

    // Al tick de les 04:30 encara no toca; al de les 05:00 es reintenta i ja respon.
    setNow(new Date('2026-12-04T04:30:00Z'));
    expect((await sync([AGENDA])).result).toMatchObject({ status: 'waiting' });
    setNow(new Date('2026-12-04T05:00:00Z'));
    const retry = await sync([AGENDA]);
    expect(retry.result).toMatchObject({ status: 'success', intents: 2, nous_inserits: 0 });
    expect(await syncState()).toMatchObject({ status: 'success', day: '2026-12-04', attempts: 2 });

    // #280: cada execució que ha cridat l'API queda a l'historial; el tick de les 04:30, que no ha fet res, no.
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
    // Primera pàgina plena (1.000 elements) i la segona amb un JSON tallat.
    const template = raw('2026112400010');
    const fullPage = Array.from({ length: 1000 }, (_, i) => ({ ...template, codi: `20991${String(i).padStart(5, '0')}` }));
    await expect(sync([fullPage, { text: '[{"codi": "2026' }])).rejects.toThrow("Error llegint el JSON de l'API.");

    expect(await Event.countDocuments()).toBe(0);
    expect(await syncState()).toMatchObject({ status: 'failed', lastError: "Error llegint el JSON de l'API." });
    expect((await listEvents()).total).toBe(0);
  });
});
