import fs from 'node:fs';
import mongoose from 'mongoose';
import { jest } from '@jest/globals';
import Event from '../../src/models/Event.js';
import { initializeEventIndexes } from '../../src/config/eventIndexes.js';
import { loadTrigger } from '../atlasLoader.js';
import { atlasHttp, startAgendaApi } from '../agendaApiServer.js';

// #281 (HU #56): reintents (#279) i registre d'errors (#280) de la ingesta contra una API de Dades Obertes simulada
// per HTTP (tests/agendaApiServer.js). Els errors de xarxa són reals (connexió tallada, temps esgotat) i les esperes
// entre reintents també: es mesuren amb el temps entre les peticions que rep el servidor. La BD és MongoDB real.
// La CI ho executa amb el MongoDB del workflow:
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

// Registres reals de l'Agenda Cultural (vegeu ingestion.integration.js): 13 elements, 10 de vàlids.
const AGENDA = JSON.parse(fs.readFileSync(new URL('../fixtures/agenda-cultural.json', import.meta.url), 'utf8'));
const VALID = 10;
const DAY = new Date('2026-12-03T04:00:00Z'); // primer tick del cron del dia de les dades
const TIMEOUT_MS = 1000; // temps màxim de cada petició (a Atlas el posa la plataforma)
const RETRY_TEST_TIMEOUT_MS = 40000; // les esperes reals de 2 + 4 + 8 s

// Només es simula el rellotge (Date); els temporitzadors són reals perquè les esperes i la xarxa ho siguin.
const setNow = (date) => jest.useFakeTimers({
  now: date,
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate',
    'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
});

let api;
let logs;
let errors;
const run = (options) => {
  const { db } = mongoose.connection;
  return loadTrigger({
    services: { get: (name) => (name === 'Caliu' ? { db: () => ({ collection: (c) => db.collection(c) }) } : null) },
    http: atlasHttp(api, { timeoutMs: TIMEOUT_MS }),
  }).run(options);
};
const syncState = () => mongoose.connection.db.collection('estatSincronitzacio').findOne({ _id: 'daily_agenda_sync' });
const errorLines = () => errors.mock.calls.map(([line]) => line);
const summaries = () => logs.mock.calls.map(([line]) => line).filter((line) => line.startsWith('Resum de la ingesta: '))
  .map((line) => JSON.parse(line.slice('Resum de la ingesta: '.length)));
// Temps entre peticions consecutives que ha rebut l'API simulada.
const gaps = () => api.requests.slice(1).map((request, i) => request.at - api.requests[i].at);

beforeAll(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  api = await startAgendaApi(AGENDA);
}, 15000);
beforeEach(async () => {
  await mongoose.connection.db.dropDatabase();
  await initializeEventIndexes();
  api.reset();
  logs = jest.spyOn(console, 'log').mockImplementation(() => {});
  errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  setNow(DAY);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});
afterAll(async () => {
  await api?.close();
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe('#281 reintents i registre de la ingesta amb l’API de Dades Obertes simulada', () => {
  it('sense errors, una sola petició i un resum sense errors', async () => {
    const result = await run();

    expect(result).toMatchObject({ status: 'success', nous_inserits: VALID });
    expect(result).not.toHaveProperty('reintents');
    expect(api.requests).toHaveLength(1);
    const [{ path, query }] = api.requests;
    expect(path).toBe('/resource/rhpv-yr4f.json');
    expect(Object.fromEntries(query)).toMatchObject({ $limit: '1000', $offset: '0', $order: 'data_inici ASC, codi ASC' });
    expect(query.get('$where')).toContain("data_fi>='2026-12-03'");

    expect(errorLines()).toEqual([]);
    expect(summaries()).toEqual([expect.objectContaining({
      resultat: 'success', peticions: 1, reintents: 0, llegits: AGENDA.length, processats: VALID, inserits: VALID, errors: 0,
    })]);
    expect(await Event.countDocuments()).toBe(VALID);
  });

  it('es recupera d’una saturació, una connexió tallada i un temps esgotat, amb esperes creixents', async () => {
    api.script([
      { status: 503, headers: { 'Retry-After': '1' }, body: '{"message":"Service Unavailable"}' },
      { reset: true },
      { delayMs: TIMEOUT_MS + 500 },
    ]);
    const result = await run();

    expect(result).toMatchObject({ status: 'success', intents: 1, nous_inserits: VALID, reintents: 3 });
    // La petició i els 3 reintents, tots amb la mateixa URL.
    expect(api.requests).toHaveLength(4);
    expect(new Set(api.requests.map((r) => r.query.toString())).size).toBe(1);
    // Esperes reals de 2, 4 i 8 s (el Retry-After d'1 s no l'escurça); la 3a inclou el temps esgotat.
    const [first, second, third] = gaps();
    expect(first).toBeGreaterThanOrEqual(2000 - 50);
    expect(first).toBeLessThan(3500);
    expect(second).toBeGreaterThanOrEqual(4000 - 50);
    expect(second).toBeLessThan(5500);
    expect(third).toBeGreaterThanOrEqual(TIMEOUT_MS + 8000 - 50);

    // Una línia per error, amb l'error de xarxa real.
    expect(errorLines()).toEqual([
      'Error de la ingesta [saturacio] {"pagina":1,"estat_http":503}: L\'API està saturada (503). Reintent 1/3 d\'aquesta execució en 2 s.',
      expect.stringMatching(/^Error de la ingesta \[connexio\] \{"pagina":1\}: No s'ha pogut connectar amb l'API: (socket hang up|read ECONNRESET)\. Reintent 2\/3 d'aquesta execució en 4 s\.$/),
      `Error de la ingesta [connexio] {"pagina":1}: No s'ha pogut connectar amb l'API: timeout de ${TIMEOUT_MS} ms. Reintent 3/3 d'aquesta execució en 8 s.`,
    ]);
    const state = await syncState();
    expect(state).toMatchObject({ status: 'success', lastError: null });
    expect(state.ultimaExecucio).toMatchObject({ resultat: 'success', peticions: 4, reintents: 3, errors: 3 });
    expect(state.ultimaExecucio.detall_errors.map((e) => e.tipus)).toEqual(['saturacio', 'connexio', 'connexio']);
    expect(await Event.countDocuments()).toBe(VALID);
  }, RETRY_TEST_TIMEOUT_MS);

  it('si l’API no es recupera, fa 3 reintents, cancel·la sense escriure res i el reintent del cron ho completa', async () => {
    api.script(Array(4).fill({ status: 503, body: '{"message":"Service Unavailable"}' }));
    const result = await run();

    expect(result).toMatchObject({ status: 'retry_scheduled', intents: 1, proper_intent: '2026-12-03T04:30:00.000Z' });
    expect(api.requests).toHaveLength(4); // cap cinquena petició
    expect(gaps().map((gap) => Math.round(gap / 1000))).toEqual([2, 4, 8]);
    expect(await Event.countDocuments()).toBe(0);
    expect(errorLines()).toHaveLength(4);
    expect(errorLines()[3]).toBe(
      'Error de la ingesta [saturacio] {"pagina":1,"estat_http":503}: L\'API està saturada (503). Ingesta cancel·lada: ja s\'han fet els 3 reintents.',
    );
    expect((await syncState()).ultimaExecucio).toMatchObject({
      resultat: 'retry_scheduled', peticions: 4, reintents: 3, errors: 4, proper_intent: new Date('2026-12-03T04:30:00Z'),
    });

    // Tick de les 04:30: l'API ja respon i la ingesta es completa.
    api.reset();
    setNow(new Date('2026-12-03T04:30:00Z'));
    expect(await run()).toMatchObject({ status: 'success', intents: 2, nous_inserits: VALID });
    const { historial } = await syncState();
    expect(historial.map((r) => [r.intent, r.resultat, r.errors])).toEqual([[1, 'retry_scheduled', 4], [2, 'success', 0]]);
  }, RETRY_TEST_TIMEOUT_MS);

  it('un Retry-After llarg no s’espera dins l’execució: es reprograma i queda registrat', async () => {
    api.script([{ status: 429, headers: { 'Retry-After': '3600' }, body: '' }]);
    const result = await run();

    expect(result).toMatchObject({ status: 'retry_scheduled', proper_intent: '2026-12-03T05:00:00.000Z' });
    expect(api.requests).toHaveLength(1);
    expect(errorLines()).toEqual([
      'Error de la ingesta [saturacio] {"pagina":1,"estat_http":429}: L\'API està saturada (429). Retry-After de 3600 s: no s\'espera ara.',
    ]);
  });

  it('una resposta no temporal (404) no es reintenta i queda registrada', async () => {
    api.script([{ status: 404, body: '{"message":"dataset not found"}' }]);
    await expect(run()).rejects.toThrow('Error de l\'API (404)');

    expect(api.requests).toHaveLength(1);
    expect(errorLines()).toEqual([
      'Error de la ingesta [api] {"estat_http":404,"pagina":1}: Error de l\'API (404): {"message":"dataset not found"}. No es reintenta.',
    ]);
    expect(await syncState()).toMatchObject({ status: 'failed', ultimaExecucio: { resultat: 'failed', errors: 1 } });
  });

  it('una resposta tallada (JSON trencat) no es reintenta i queda registrada', async () => {
    api.script([{ status: 200, body: '[{"codi": "2026' }]);
    await expect(run()).rejects.toThrow('Error llegint el JSON de l\'API.');

    expect(api.requests).toHaveLength(1);
    expect(errorLines()).toEqual([expect.stringMatching(/^Error de la ingesta \[json\] \{"pagina":1\}: Error llegint el JSON de l'API\./)]);
    expect(await Event.countDocuments()).toBe(0);
    expect((await syncState()).ultimaExecucio.detall_errors).toEqual([expect.objectContaining({ tipus: 'json', pagina: 1 })]);
  });
});
