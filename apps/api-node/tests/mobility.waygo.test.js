import { jest } from '@jest/globals';
import http from 'node:http';
import request from 'supertest';

// #348: proves de GET /events/{id}/mobility contra un WayGo simulat de veritat (servidor HTTP local), sense
// simular fetch. Així es comprova la crida real (URL, paràmetres, capçalera) i el temps d'espera.
const findById = jest.fn();
jest.unstable_mockModule('../src/models/Event.js', () => ({
  default: { findById, find: jest.fn(), countDocuments: jest.fn(), aggregate: jest.fn() },
}));

const { default: app } = await import('../src/app.js');

const ID = '64b7f0c2a1b2c3d4e5f60718';
const KEY = 'clau-del-waygo-simulat';
const BCN = { _id: ID, title: 'Concert', municipality: 'Barcelona', location: { type: 'Point', coordinates: [2.1701, 41.387] } };
const UNAVAILABLE = { available: false, origin: null, summary: null, total: 0, points: [] };

// Format real de WayGo (apps/partners/serializers.py del seu backend).
const STATION = {
  type: 'bike_station', point_id: 'bicing_20', name: 'PL. CATALUNYA, 20', address: 'PL. CATALUNYA, 20',
  distance_meters: 72.01, maps_url: 'https://www.google.com/maps/dir/?api=1&destination=41.3864,2.1705',
  available_electric_bikes: 11, available_mechanical_bikes: 0, available_slots: 19, system: 'Bicing',
};

// Comportament del WayGo simulat per a cada prova: (req, res) => void.
let behaviour;
let requests;
let timers;
// Respon més tard; el temporitzador es neteja en acabar cada prova perquè Jest no quedi esperant.
const later = (ms, fn) => timers.push(setTimeout(fn, ms));
let server;
let logged;
const original = { url: process.env.WAYGO_API_URL, key: process.env.WAYGO_API_KEY, timeout: process.env.WAYGO_TIMEOUT_MS };

const reply = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push({ url: new URL(req.url, 'http://waygo'), key: req.headers['x-api-key'] });
    // Com WayGo: sense la clau de Caliu, 403.
    if (req.headers['x-api-key'] !== KEY) return reply(res, 403, { detail: 'forbidden' });
    return behaviour(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  process.env.WAYGO_API_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.WAYGO_API_KEY = KEY;
  delete process.env.WAYGO_TIMEOUT_MS;
  requests = [];
  timers = [];
  behaviour = (_req, res) => reply(res, 200, { results: [STATION] });
  findById.mockReset().mockReturnValue({ lean: () => Promise.resolve(BCN) });
  logged = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  timers.forEach(clearTimeout);
  server.closeAllConnections();
  for (const [name, value] of [['WAYGO_API_URL', original.url], ['WAYGO_API_KEY', original.key], ['WAYGO_TIMEOUT_MS', original.timeout]]) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const get = () => request(app).get(`/events/${ID}/mobility`);

describe('#348 GET /events/{id}/mobility amb WayGo simulat', () => {
  it('fa la crida real a WayGo i en retorna els punts amb coordenades', async () => {
    const res = await get();

    expect(requests).toHaveLength(1);
    const [{ url, key }] = requests;
    expect(url.pathname).toBe('/api/external/nearby-mobility/');
    expect(Object.fromEntries(url.searchParams)).toEqual({ lat: '41.387', lon: '2.1701', radius: '1500' });
    expect(key).toBe(KEY);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ available: true, origin: { lat: 41.387, lng: 2.1701 }, total: 1 });
    expect(res.body.points[0]).toMatchObject({ id: 'bicing_20', lat: 41.3864, lng: 2.1705, freeSlots: 19 });
    expect(JSON.stringify(res.body)).not.toContain(KEY);
  });

  it('si WayGo tarda més que WAYGO_TIMEOUT_MS, respon sense la secció i no espera WayGo', async () => {
    process.env.WAYGO_TIMEOUT_MS = '100';
    behaviour = (_req, res) => later(2_000, () => reply(res, 200, { results: [STATION] }));

    const started = Date.now();
    const res = await get();

    expect(res.status).toBe(200);
    expect(res.body).toEqual(UNAVAILABLE);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(logged.mock.calls.flat().join(' ')).toContain('ha tardat massa');
  });

  it('si WayGo respon dins del temps màxim, es mostra la secció', async () => {
    process.env.WAYGO_TIMEOUT_MS = '1000';
    behaviour = (_req, res) => later(50, () => reply(res, 200, { results: [STATION] }));
    expect((await get()).body.available).toBe(true);
  });

  it.each([
    ['rebutja la clau (403)', () => { process.env.WAYGO_API_KEY = 'una-altra-clau'; }],
    ['falla (500)', () => { behaviour = (_req, res) => reply(res, 500, { detail: 'error' }); }],
    ['respon un cos que no és JSON', () => { behaviour = (_req, res) => reply(res, 200, '<html>no</html>'); }],
    ['talla la connexió', () => { behaviour = (req) => req.socket.destroy(); }],
    ['no retorna cap punt', () => { behaviour = (_req, res) => reply(res, 200, { results: [] }); }],
  ])('si WayGo %s, la fitxa es mostra sense la secció', async (_label, setup) => {
    setup();
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual(UNAVAILABLE);
    expect(logged.mock.calls.flat().join(' ')).not.toContain(KEY);
  });

  it('si WayGo no està en marxa, la fitxa es mostra sense la secció', async () => {
    const closed = http.createServer();
    await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address();
    await new Promise((resolve) => closed.close(resolve));
    process.env.WAYGO_API_URL = `http://127.0.0.1:${port}`;

    expect((await get()).body).toEqual(UNAVAILABLE);
    expect(requests).toHaveLength(0);
  });
});
