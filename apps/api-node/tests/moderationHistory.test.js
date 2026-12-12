import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import Session from '../src/models/Session.js';
import AccioModeracio, { MODERATION_ACTIONS } from '../src/models/AccioModeracio.js';
import { parseModerationLogQuery } from '../src/domain/moderation.js';
import app from '../src/app.js';

// Historial de moderació per al panell d'administració (#333). Models simulats: cap connexió MongoDB.
// El mateix amb MongoDB real és a tests/integration/admin.integration.js (#335).
const SECRET = 'caliu-test-only-secret-with-at-least-32-bytes';
const ADMIN_ID = '64b7f0c2a1b2c3d4e5f60718';
const USER_ID = '64b7f0c2a1b2c3d4e5f60719';
const ENTRY_ID = '64b7f0c2a1b2c3d4e5f60720';
const AT = new Date('2026-12-09T10:00:00Z');
const originalSecret = process.env.JWT_SECRET;
const oid = (id) => new mongoose.Types.ObjectId(id);
const parse = (query, fixed) => parseModerationLogQuery(query, MODERATION_ACTIONS, fixed);
let people;

const asAdmin = (req) => req.auth(jwt.sign({ jti: 'a'.repeat(64) }, SECRET, {
  algorithm: 'HS256', subject: ADMIN_ID, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
}), { type: 'bearer' });

function findChain(result) {
  const chain = {};
  for (const step of ['sort', 'skip', 'limit']) chain[step] = jest.fn(() => chain);
  chain.lean = async () => result;
  return chain;
}

beforeEach(() => {
  process.env.JWT_SECRET = SECRET;
  people = {
    [ADMIN_ID]: { _id: ADMIN_ID, username: 'Admin_1', email: 'admin@example.cat', preferences: [], role: 'admin', sessionVersion: 0 },
    [USER_ID]: {
      _id: USER_ID, username: 'Anna_1', email: 'anna@example.cat', role: 'user', createdAt: AT,
      block: { reason: 'Spam', at: AT, by: ADMIN_ID },
    },
  };
  jest.spyOn(User, 'findById').mockImplementation((id) => {
    const found = () => (people[String(id)] ? { ...people[String(id)] } : null);
    return { lean: async () => found(), select: () => ({ lean: async () => found() }) };
  });
  jest.spyOn(User, 'find').mockReturnValue({
    select: () => ({ lean: async () => Object.values(people).map(({ _id, username }) => ({ _id, username })) }),
  });
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
});
afterEach(() => { jest.restoreAllMocks(); });
afterAll(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});

describe('#333 filtres de l\'historial', () => {
  it('filtra per l\'administrador que ha fet l\'acció', () => {
    expect(parse({ adminId: ADMIN_ID.toUpperCase() }).filter).toEqual({ admin: oid(ADMIN_ID) });
  });

  it('un interval de dates: `to` amb només la data inclou tot aquell dia (UTC)', () => {
    expect(parse({ from: '2026-12-01', to: '2026-12-09' }).filter).toEqual({
      at: { $gte: new Date('2026-12-01T00:00:00.000Z'), $lte: new Date('2026-12-09T23:59:59.999Z') },
    });
  });

  it('accepta data i hora amb zona, i només un dels dos extrems', () => {
    expect(parse({ from: '2026-12-09T10:00:00+01:00' }).filter).toEqual({ at: { $gte: new Date('2026-12-09T09:00:00Z') } });
    expect(parse({ to: '2026-12-09T10:30Z' }).filter).toEqual({ at: { $lte: new Date('2026-12-09T10:30:00Z') } });
  });

  it('combina tots els filtres', () => {
    expect(parse({ userId: USER_ID, adminId: ADMIN_ID, action: 'block', from: '2026-12-01' }).filter).toEqual({
      user: oid(USER_ID), admin: oid(ADMIN_ID), action: 'block', at: { $gte: new Date('2026-12-01T00:00:00Z') },
    });
  });

  it.each([
    ['un adminId invàlid', { adminId: 'x' }],
    ['un adminId objecte', { adminId: { $ne: null } }],
    ['una data sense format ISO', { from: '09/12/2026' }],
    ['una data impossible', { from: '2026-13-45' }],
    ['un dia que no existeix', { from: '2026-02-30' }],
    ['un dia que no existeix amb hora i zona', { to: '2026-02-30T10:00:00+01:00' }],
    ['el 29 de febrer d\'un any no de traspàs', { from: '2026-02-29' }],
    ['el dia 31 d\'un mes de 30 dies', { to: '2026-04-31T23:00Z' }],
    ['una hora sense zona', { from: '2026-12-09T10:00:00' }],
    ['una data repetida', { from: ['2026-12-01', '2026-12-02'] }],
    ['from posterior a to', { from: '2026-12-10', to: '2026-12-09' }],
  ])('rebutja %s amb 400', (_label, query) => {
    expect(() => parse(query)).toThrow(expect.objectContaining({ status: 400 }));
  });

  it('accepta el 29 de febrer d\'un any de traspàs i l\'últim dia de cada mes', () => {
    expect(parse({ from: '2028-02-29', to: '2028-02-29' }).filter).toEqual({
      at: { $gte: new Date('2028-02-29T00:00:00.000Z'), $lte: new Date('2028-02-29T23:59:59.999Z') },
    });
    expect(parse({ from: '2026-04-30T10:00:00+02:00', to: '2026-12-31' }).filter.at.$gte).toEqual(new Date('2026-04-30T08:00:00Z'));
  });

  it('a l\'historial d\'un usuari, l\'usuari ve del camí i no s\'accepta userId', () => {
    expect(parse({ action: 'block' }, { user: USER_ID }).filter).toEqual({ user: oid(USER_ID), action: 'block' });
    expect(() => parse({ userId: ADMIN_ID }, { user: USER_ID })).toThrow(expect.objectContaining({ status: 400 }));
  });
});

describe('#333 GET /admin/users/:id/moderation-actions', () => {
  const history = (id = USER_ID, query = '') => asAdmin(request(app).get(`/admin/users/${id}/moderation-actions${query}`));

  it('retorna l\'estat actual de l\'usuari i el seu historial, del més recent al més antic', async () => {
    const chain = findChain([{ _id: ENTRY_ID, action: 'block', admin: ADMIN_ID, user: USER_ID, reason: 'Spam', at: AT }]);
    jest.spyOn(AccioModeracio, 'find').mockReturnValue(chain);
    jest.spyOn(AccioModeracio, 'countDocuments').mockResolvedValue(1);
    const res = await history(USER_ID, '?action=block');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      user: {
        id: USER_ID, username: 'Anna_1', email: 'anna@example.cat', role: 'user', status: 'blocked',
        block: { reason: 'Spam', at: AT.toISOString(), by: ADMIN_ID }, createdAt: AT.toISOString(),
      },
      items: [{
        id: ENTRY_ID, action: 'block', reason: 'Spam', at: AT.toISOString(),
        admin: { id: ADMIN_ID, username: 'Admin_1' }, user: { id: USER_ID, username: 'Anna_1' },
      }],
      page: 1, limit: 20, total: 1,
    });
    expect(AccioModeracio.find).toHaveBeenCalledWith({ user: oid(USER_ID), action: 'block' });
    expect(chain.sort).toHaveBeenCalledWith({ at: -1, _id: -1 });
  });

  it('d\'un compte esborrat, `user` és null però l\'historial es conserva', async () => {
    delete people[USER_ID];
    jest.spyOn(AccioModeracio, 'find').mockReturnValue(findChain([
      { _id: ENTRY_ID, action: 'block', admin: ADMIN_ID, user: USER_ID, reason: 'Spam', at: AT },
    ]));
    jest.spyOn(AccioModeracio, 'countDocuments').mockResolvedValue(1);
    const res = await history();
    expect(res.status).toBe(200);
    expect(res.body.user).toBeNull();
    expect(res.body.items[0].user).toEqual({ id: USER_ID, username: null });
  });

  it('un id invàlid o paràmetres invàlids: 400 sense consultar res', async () => {
    jest.spyOn(AccioModeracio, 'find');
    expect((await history('x')).status).toBe(400);
    expect((await history(USER_ID, `?userId=${ADMIN_ID}`)).status).toBe(400);
    expect((await history(USER_ID, '?from=ahir')).status).toBe(400);
    expect((await history(USER_ID, '?from=2026-02-30')).status).toBe(400);
    expect(AccioModeracio.find).not.toHaveBeenCalled();
  });

  it('un usuari normal no el pot llegir: 403', async () => {
    people[ADMIN_ID].role = 'user';
    jest.spyOn(AccioModeracio, 'find');
    const res = await history();
    expect(res.status).toBe(403);
    expect(AccioModeracio.find).not.toHaveBeenCalled();
  });
});

describe('#333 GET /admin/moderation-actions amb els filtres nous', () => {
  it('passa els filtres d\'administrador i dates a la consulta', async () => {
    jest.spyOn(AccioModeracio, 'find').mockReturnValue(findChain([]));
    jest.spyOn(AccioModeracio, 'countDocuments').mockResolvedValue(0);
    const res = await asAdmin(request(app).get(`/admin/moderation-actions?adminId=${ADMIN_ID}&from=2026-12-01&to=2026-12-09`));
    expect(res.status).toBe(200);
    expect(AccioModeracio.find).toHaveBeenCalledWith({
      admin: oid(ADMIN_ID),
      at: { $gte: new Date('2026-12-01T00:00:00.000Z'), $lte: new Date('2026-12-09T23:59:59.999Z') },
    });
  });
});
