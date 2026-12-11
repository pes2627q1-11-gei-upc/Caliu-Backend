import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { WebSocket } from 'ws';
import User from '../src/models/User.js';
import Session from '../src/models/Session.js';
import DeviceToken from '../src/models/DeviceToken.js';
import AccioModeracio from '../src/models/AccioModeracio.js';
import { authRateLimitStore } from '../src/middlewares/authRateLimit.js';
import { authenticateAccessToken } from '../src/middlewares/auth.js';
import { MAX_REASON_LENGTH, moderatedUser, validateReason } from '../src/domain/moderation.js';
import { CLOSE, REALTIME_PATH } from '../src/sockets/realtime.js';
import app from '../src/app.js';
import { signTestToken, useRealtimeServer } from './realtimeTestServer.js';

// Bloquejar i desbloquejar usuaris (#322). Models simulats: cap connexió MongoDB. El comportament de
// l'actualització condicional amb MongoDB real es prova a tests/integration/moderation.integration.js.
const SECRET = 'caliu-test-only-secret-with-at-least-32-bytes';
const PASSWORD = 'Contrasenya-de-prova-42';
const ADMIN_ID = '64b7f0c2a1b2c3d4e5f60718';
const TARGET_ID = '64b7f0c2a1b2c3d4e5f60719';
const JTI = 'a'.repeat(64);
const BLOCKED_AT = new Date('2026-12-09T10:00:00Z');
const originalSecret = process.env.JWT_SECRET;
const originalTtl = process.env.JWT_TTL_SECONDS;
let users;
let passwordHash;

const adminToken = () => jwt.sign({ jti: JTI }, SECRET, {
  algorithm: 'HS256', subject: ADMIN_ID, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
});
const asAdmin = (req) => req.auth(adminToken(), { type: 'bearer' });
const block = (id = TARGET_ID, body = { reason: 'Insults al xat' }) => asAdmin(request(app).post(`/admin/users/${id}/block`).send(body));
const unblock = (id = TARGET_ID, body = { reason: 'Ha demanat perdó' }) => asAdmin(request(app).post(`/admin/users/${id}/unblock`).send(body));
const blockedTarget = () => ({ ...users[TARGET_ID], block: { reason: 'Insults al xat', at: BLOCKED_AT, by: ADMIN_ID } });

beforeAll(async () => { passwordHash = await bcrypt.hash(PASSWORD, 4); });
beforeEach(() => {
  authRateLimitStore.resetAll();
  process.env.JWT_SECRET = SECRET;
  process.env.JWT_TTL_SECONDS = '3600';
  users = {
    [ADMIN_ID]: { _id: ADMIN_ID, email: 'admin@example.cat', username: 'Admin_1', preferences: [], role: 'admin', sessionVersion: 0 },
    [TARGET_ID]: { _id: TARGET_ID, email: 'usuari@example.cat', username: 'Usuari_1', preferences: [], role: 'user', sessionVersion: 3 },
  };
  jest.spyOn(User, 'findById').mockImplementation((id) => {
    const found = () => (users[String(id)] ? structuredClone(users[String(id)]) : null);
    return { lean: async () => found(), select: () => ({ lean: async () => found() }) };
  });
  // Per defecte l'actualització condicional no troba cap document; cada test diu què retorna.
  jest.spyOn(User, 'findOneAndUpdate').mockReturnValue({ lean: async () => null });
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(Session, 'deleteMany').mockResolvedValue({ deletedCount: 2 });
  jest.spyOn(DeviceToken, 'deleteMany').mockResolvedValue({ deletedCount: 1 });
  // Registre de moderació (#324): es prova a tests/moderationLog.test.js.
  jest.spyOn(AccioModeracio, 'create').mockImplementation(async (data) => ({ _id: 'entrada', ...data }));
  jest.spyOn(AccioModeracio, 'deleteOne').mockResolvedValue({ deletedCount: 1 });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  delete app.locals.realtime;
});
afterAll(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
  if (originalTtl === undefined) delete process.env.JWT_TTL_SECONDS;
  else process.env.JWT_TTL_SECONDS = originalTtl;
});

describe('#322 motiu i vista de moderació', () => {
  it('retorna el motiu sense espais als extrems', () => {
    expect(validateReason({ reason: '  Spam  ' })).toBe('Spam');
    expect(validateReason({ reason: 'x'.repeat(MAX_REASON_LENGTH) })).toHaveLength(MAX_REASON_LENGTH);
  });

  it.each([
    ['sense cos', undefined],
    ['sense motiu', {}],
    ['motiu buit', { reason: '' }],
    ['només espais', { reason: '   ' }],
    ['un número', { reason: 42 }],
    ['una llista', { reason: ['Spam'] }],
    [`de més de ${MAX_REASON_LENGTH} caràcters`, { reason: 'x'.repeat(MAX_REASON_LENGTH + 1) }],
    ['amb camps desconeguts', { reason: 'Spam', until: '2027-01-01' }],
  ])('rebutja un motiu %s amb 400', (_label, body) => {
    expect(() => validateReason(body)).toThrow(expect.objectContaining({ status: 400 }));
  });

  it('la vista per als administradors no inclou el correu ni camps interns', () => {
    const view = moderatedUser({ ...blockedTarget(), passwordHash: 'x', sessionVersion: 4 });
    expect(view).toEqual({
      id: TARGET_ID, username: 'Usuari_1', role: 'user', blocked: true,
      block: { reason: 'Insults al xat', at: BLOCKED_AT.toISOString(), by: ADMIN_ID },
    });
    expect(moderatedUser(users[TARGET_ID])).toMatchObject({ blocked: false, block: null });
  });
});

describe('#322 POST /admin/users/:id/block', () => {
  it('bloqueja amb un sol update condicional que també invalida els tokens', async () => {
    User.findOneAndUpdate.mockReturnValue({ lean: async () => blockedTarget() });
    const res = await block(TARGET_ID.toUpperCase(), { reason: '  Insults al xat  ' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(moderatedUser(blockedTarget()));
    const [filter, update, options] = User.findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({ _id: TARGET_ID, role: { $ne: 'admin' }, block: { $exists: false } });
    expect(update).toEqual({
      $set: { block: { reason: 'Insults al xat', at: expect.any(Date), by: ADMIN_ID } },
      $inc: { sessionVersion: 1 },
    });
    expect(options).toMatchObject({ new: true, runValidators: true });
  });

  it('esborra totes les sessions i els dispositius de l\'usuari', async () => {
    User.findOneAndUpdate.mockReturnValue({ lean: async () => blockedTarget() });
    expect((await block()).status).toBe(200);
    expect(Session.deleteMany).toHaveBeenCalledWith({ userId: TARGET_ID });
    expect(DeviceToken.deleteMany).toHaveBeenCalledWith({ userId: TARGET_ID });
  });

  it('si la neteja falla, el bloqueig es manté (els tokens ja no valen) i només es registra', async () => {
    User.findOneAndUpdate.mockReturnValue({ lean: async () => blockedTarget() });
    Session.deleteMany.mockRejectedValue(new Error('mongodb://usuari:secret@host'));
    const res = await block();
    expect(res.status).toBe(200);
    expect(JSON.stringify(console.error.mock.calls)).not.toContain('secret');
  });

  it.each([
    ['no-es-un-id'],
    ['64b7f0c2a1b2c3d4e5f6071'],
  ])('id %p: 400 sense tocar la BD', async (id) => {
    const res = await block(id);
    expect(res.status).toBe(400);
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it.each([
    [{}],
    [{ reason: '  ' }],
    [{ reason: 'Spam', role: 'admin' }],
  ])('motiu %p: 400 sense tocar la BD', async (body) => {
    const res = await block(TARGET_ID, body);
    expect(res.status).toBe(400);
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('un usuari que no existeix: 404', async () => {
    const res = await block('64b7f0c2a1b2c3d4e5f60799');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Usuari no trobat', code: 'USER_NOT_FOUND' });
  });

  it('un usuari ja bloquejat: 409 i no es torna a tancar res', async () => {
    users[TARGET_ID] = blockedTarget();
    const res = await block();
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'L’usuari ja està bloquejat', code: 'USER_ALREADY_BLOCKED' });
    expect(Session.deleteMany).not.toHaveBeenCalled();
  });

  it.each([
    ['un altre administrador', TARGET_ID],
    ['un mateix', ADMIN_ID],
  ])('%s no es pot bloquejar: 409', async (_label, id) => {
    users[TARGET_ID].role = 'admin';
    const res = await block(id);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'No es pot bloquejar un administrador', code: 'CANNOT_BLOCK_ADMIN' });
    expect(Session.deleteMany).not.toHaveBeenCalled();
  });

  it('un usuari normal no pot bloquejar: 403 sense tocar la BD', async () => {
    users[ADMIN_ID].role = 'user';
    const res = await block();
    expect(res.status).toBe(403);
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('#322 POST /admin/users/:id/unblock', () => {
  it('treu el bloqueig amb un update condicional', async () => {
    User.findOneAndUpdate.mockReturnValue({ lean: async () => users[TARGET_ID] });
    const res = await unblock();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: TARGET_ID, blocked: false, block: null });
    expect(User.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: TARGET_ID, block: { $exists: true } }, { $unset: { block: '' } }, { new: true },
    );
  });

  it('el motiu també és obligatori per desbloquejar', async () => {
    expect((await unblock(TARGET_ID, {})).status).toBe(400);
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('un usuari que no estava bloquejat: 409', async () => {
    const res = await unblock();
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'L’usuari no està bloquejat', code: 'USER_NOT_BLOCKED' });
  });

  it('un usuari que no existeix: 404', async () => {
    expect((await unblock('64b7f0c2a1b2c3d4e5f60799')).status).toBe(404);
  });
});

describe('#322 un compte bloquejat no pot iniciar sessió', () => {
  beforeEach(() => {
    jest.spyOn(User, 'findOne').mockImplementation(() => ({
      select: async () => ({ ...users[TARGET_ID], passwordHash }),
    }));
    jest.spyOn(Session, 'create').mockImplementation(async (data) => data);
  });
  const login = (password = PASSWORD) => request(app).post('/auth/login').send({ email: 'usuari@example.cat', password });

  it('amb la contrasenya correcta: 403 ACCOUNT_BLOCKED i cap sessió nova', async () => {
    users[TARGET_ID] = blockedTarget();
    const res = await login();
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'El compte està bloquejat', code: 'ACCOUNT_BLOCKED' });
    expect(Session.create).not.toHaveBeenCalled();
  });

  it('amb una contrasenya incorrecta: 401, sense revelar el bloqueig', async () => {
    users[TARGET_ID] = blockedTarget();
    const res = await login('Una-altra-contrasenya-1');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Credencials incorrectes' });
  });

  it('desbloquejat, torna a entrar amb normalitat', async () => {
    expect((await login()).status).toBe(200);
  });

  it('un token d\'un compte bloquejat no autentica encara que la sessió i la versió encaixin', async () => {
    users[TARGET_ID] = { ...blockedTarget(), sessionVersion: 0 };
    const token = signTestToken({ subject: TARGET_ID, secret: SECRET });
    await expect(authenticateAccessToken(token)).resolves.toBeNull();
    users[TARGET_ID] = { ...users[TARGET_ID], block: undefined };
    await expect(authenticateAccessToken(token)).resolves.not.toBeNull();
  });
});

describe('#322 bloquejar tanca els WebSockets de l\'usuari', () => {
  const rt = useRealtimeServer({ heartbeatIntervalMs: 1000, authTimeoutMs: 1000 });

  function connectAs(id) {
    const ws = new WebSocket(`${rt.url}${REALTIME_PATH}`, {
      headers: { Authorization: `Bearer ${signTestToken({ subject: id, secret: SECRET })}` },
    });
    ws.on('error', () => {});
    rt.clients.push(ws);
    return new Promise((resolve, reject) => {
      ws.once('message', () => resolve(ws));
      ws.once('close', (code) => reject(new Error(`tancat amb ${code}`)));
    });
  }
  const nextClose = (ws) => new Promise((resolve) => {
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString('utf8') }));
  });

  it('tanca amb 4005 totes les connexions del bloquejat i cap de les dels altres', async () => {
    users[TARGET_ID].sessionVersion = 0;
    app.locals.realtime = rt.realtime;
    const [mobil, web, admin] = await Promise.all([connectAs(TARGET_ID), connectAs(TARGET_ID), connectAs(ADMIN_ID)]);
    User.findOneAndUpdate.mockReturnValue({ lean: async () => blockedTarget() });
    const closes = Promise.all([nextClose(mobil), nextClose(web)]);
    expect((await block()).status).toBe(200);
    const expected = { code: CLOSE.ACCOUNT_BLOCKED.code, reason: CLOSE.ACCOUNT_BLOCKED.reason };
    await expect(closes).resolves.toEqual([expected, expected]);
    expect(admin.readyState).toBe(WebSocket.OPEN);
  });

  it('closeUserSockets d\'un usuari sense connexions no fa res', () => {
    expect(rt.realtime.closeUserSockets(TARGET_ID)).toBe(0);
  });

  it('sense servidor de temps real (tests, scripts), el bloqueig funciona igual', async () => {
    User.findOneAndUpdate.mockReturnValue({ lean: async () => blockedTarget() });
    expect((await block()).status).toBe(200);
  });
});
