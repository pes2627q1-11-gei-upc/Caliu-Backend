import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import User from '../src/models/User.js';
import Event from '../src/models/Event.js';
import Session from '../src/models/Session.js';
import SyncState, { SYNC_STATE_ID } from '../src/models/SyncState.js';
import { lastSyncView } from '../src/domain/adminStats.js';
import app from '../src/app.js';

// Resum del panell d'administració (#334). Models simulats: cap connexió MongoDB.
// El mateix amb MongoDB real és a tests/integration/admin.integration.js (#335).
const SECRET = 'caliu-test-only-secret-with-at-least-32-bytes';
const ADMIN_ID = '64b7f0c2a1b2c3d4e5f60718';
const originalSecret = process.env.JWT_SECRET;
let admin;
let state;

const stats = () => request(app).get('/admin/stats').auth(jwt.sign({ jti: 'a'.repeat(64) }, SECRET, {
  algorithm: 'HS256', subject: ADMIN_ID, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
}), { type: 'bearer' });

// Estat que desa el trigger després d'una execució correcta, amb el resum de la #280.
const successState = () => ({
  _id: SYNC_STATE_ID, day: '2026-12-09', attempts: 1, status: 'success',
  lastAttemptAt: new Date('2026-12-09T04:00:00Z'), nextRetryAt: null, lastError: null,
  ultimaExecucio: {
    dia: '2026-12-09', intent: 1, resultat: 'success',
    inici: new Date('2026-12-09T04:00:00Z'), fi: new Date('2026-12-09T04:00:12.500Z'), durada_ms: 12500,
    peticions: 3, reintents: 1, llegits: 2400, processats: 2390, inserits: 15, actualitzats: 2375,
    errors: 1, detall_errors: [{ tipus: 'saturacio', missatge: 'HTTP 503' }],
  },
});

beforeEach(() => {
  process.env.JWT_SECRET = SECRET;
  admin = { _id: ADMIN_ID, username: 'Admin_1', preferences: [], role: 'admin', sessionVersion: 0 };
  state = successState();
  jest.spyOn(User, 'findById').mockImplementation(() => ({ lean: async () => ({ ...admin }) }));
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(User, 'countDocuments').mockImplementation(async (filter) => {
    if (filter.role) return 2;
    if (filter.block) return 3;
    return 120;
  });
  jest.spyOn(Event, 'countDocuments').mockImplementation(async (filter) => (filter.archivedAt === null ? 2400 : 800));
  jest.spyOn(SyncState, 'findById').mockImplementation(() => ({ lean: async () => state }));
});
afterEach(() => { jest.restoreAllMocks(); });
afterAll(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});

describe('#334 estat de l\'última sincronització', () => {
  it('una execució correcta, amb el resum de la #280', () => {
    expect(lastSyncView(successState())).toEqual({
      status: 'success', at: '2026-12-09T04:00:00.000Z', day: '2026-12-09', attempts: 1, nextRetryAt: null,
      error: null,
      summary: {
        start: '2026-12-09T04:00:00.000Z', end: '2026-12-09T04:00:12.500Z', durationMs: 12500,
        requests: 3, retries: 1, read: 2400, inserted: 15, updated: 2375, errors: 1,
      },
    });
  });

  it('un reintent programat, amb l\'error i l\'hora del proper intent', () => {
    const view = lastSyncView({
      status: 'retry_scheduled', day: '2026-12-09', attempts: 1, lastAttemptAt: new Date('2026-12-09T04:00:00Z'),
      nextRetryAt: new Date('2026-12-09T04:30:00Z'), lastError: 'HTTP 503',
    });
    expect(view).toMatchObject({ status: 'retry_scheduled', nextRetryAt: '2026-12-09T04:30:00.000Z', error: 'HTTP 503' });
  });

  it('sense el resum de la #280 (trigger anterior), summary és null', () => {
    const { ultimaExecucio: _omitted, ...old } = successState();
    expect(lastSyncView(old)).toMatchObject({ status: 'success', summary: null });
  });

  it('si el trigger no s\'ha executat mai, és null', () => {
    expect(lastSyncView(null)).toBeNull();
  });

  it('no exposa el detall dels errors ni camps desconeguts', () => {
    const view = lastSyncView({ ...successState(), intern: 'x' });
    expect(JSON.stringify(view)).not.toContain('detall_errors');
    expect(JSON.stringify(view)).not.toContain('HTTP 503');
    expect(view).not.toHaveProperty('intern');
  });

  it('valors d\'un tipus inesperat surten com a null', () => {
    expect(lastSyncView({ status: 3, day: {}, attempts: '2', lastError: ['x'], ultimaExecucio: 'no' }))
      .toEqual({ status: null, at: null, day: null, attempts: null, nextRetryAt: null, error: null, summary: null });
  });

  it('dates invàlides a lastAttemptAt i al resum surten com a null sense trencar la resta', () => {
    const state = successState();
    const view = lastSyncView({
      ...state, lastAttemptAt: new Date('no és una data'), nextRetryAt: 'ahir',
      ultimaExecucio: { ...state.ultimaExecucio, inici: 'ahir', fi: new Date(Number.NaN) },
    });
    expect(view).toMatchObject({ status: 'success', at: null, nextRetryAt: null, attempts: 1 });
    expect(view.summary).toMatchObject({ start: null, end: null, durationMs: 12500, inserted: 15 });
  });

  it('accepta les dates desades com a text ISO i descarta les que no són dates', () => {
    const view = lastSyncView({ status: 'success', lastAttemptAt: '2026-12-09T04:00:00Z', nextRetryAt: true,
      ultimaExecucio: { inici: { $date: 'x' }, fi: 8.64e15 + 1 } });
    expect(view).toMatchObject({ at: '2026-12-09T04:00:00.000Z', nextRetryAt: null });
    expect(view.summary).toMatchObject({ start: null, end: null });
  });
});

describe('#334 GET /admin/stats', () => {
  it('retorna els usuaris, els esdeveniments del catàleg i l\'última sincronització', async () => {
    const res = await stats();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      users: { total: 120, admins: 2, blocked: 3 },
      events: { catalog: 2400, archived: 800 },
      lastSync: lastSyncView(successState()),
      generatedAt: expect.any(String),
    });
    expect(User.countDocuments.mock.calls.map(([filter]) => filter)).toEqual([
      {}, { role: 'admin' }, { block: { $exists: true } },
    ]);
    // Catàleg = el que mostra GET /events: els no arxivats.
    expect(Event.countDocuments.mock.calls.map(([filter]) => filter)).toEqual([
      { archivedAt: null }, { archivedAt: { $ne: null } },
    ]);
    expect(SyncState.findById).toHaveBeenCalledWith('daily_agenda_sync');
  });

  it('sense cap sincronització encara, lastSync és null', async () => {
    state = null;
    const res = await stats();
    expect(res.status).toBe(200);
    expect(res.body.lastSync).toBeNull();
  });

  it('amb dates invàlides a l\'estat, 200 i els recomptes intactes', async () => {
    state = { ...successState(), lastAttemptAt: new Date('no és una data'),
      ultimaExecucio: { ...successState().ultimaExecucio, fi: 'demà' } };
    const res = await stats();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ users: { total: 120, admins: 2, blocked: 3 }, events: { catalog: 2400, archived: 800 } });
    expect(res.body.lastSync).toMatchObject({ status: 'success', at: null, summary: { end: null, inserted: 15 } });
  });

  it('si falla una consulta, 500 sense detalls', async () => {
    Event.countDocuments.mockRejectedValue(new Error('mongodb://usuari:secret@host'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await stats();
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });

  it('un usuari normal no hi pot accedir: 403 sense consultar res', async () => {
    admin.role = 'user';
    const res = await stats();
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ADMIN_REQUIRED');
    expect(Event.countDocuments).not.toHaveBeenCalled();
    expect(SyncState.findById).not.toHaveBeenCalled();
  });

  it('sense sessió: 401', async () => {
    expect((await request(app).get('/admin/stats')).status).toBe(401);
  });
});

describe('#334 model SyncState', () => {
  it('llegeix la col·lecció del trigger, amb l\'id de text', () => {
    expect(SyncState.collection.collectionName).toBe('estatSincronitzacio');
    expect(SyncState.schema.path('_id').instance).toBe('String');
  });
});
