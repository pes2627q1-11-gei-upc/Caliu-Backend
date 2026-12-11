import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import User from '../src/models/User.js';
import Session from '../src/models/Session.js';
import { adminUserView, parseAdminUserQuery } from '../src/domain/adminUsers.js';
import app from '../src/app.js';

// Llistat i cerca d'usuaris del panell d'administració (#332). Models simulats: cap connexió MongoDB.
// El mateix amb MongoDB real és a tests/integration/admin.integration.js (#335).
const SECRET = 'caliu-test-only-secret-with-at-least-32-bytes';
const ADMIN_ID = '64b7f0c2a1b2c3d4e5f60718';
const USER_ID = '64b7f0c2a1b2c3d4e5f60719';
const CREATED_AT = new Date('2026-12-01T10:00:00Z');
const BLOCKED_AT = new Date('2026-12-09T10:00:00Z');
const originalSecret = process.env.JWT_SECRET;
let admin;

const asAdmin = (req) => req.auth(jwt.sign({ jti: 'a'.repeat(64) }, SECRET, {
  algorithm: 'HS256', subject: ADMIN_ID, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
}), { type: 'bearer' });
const list = (query = '') => asAdmin(request(app).get(`/admin/users${query}`));

// Simula find().select().sort().skip().limit().lean() i en desa els arguments.
function findChain(result) {
  const chain = {};
  for (const step of ['select', 'sort', 'skip', 'limit']) chain[step] = jest.fn(() => chain);
  chain.lean = async () => result;
  return chain;
}

beforeEach(() => {
  process.env.JWT_SECRET = SECRET;
  admin = { _id: ADMIN_ID, username: 'Admin_1', preferences: [], role: 'admin', sessionVersion: 0 };
  jest.spyOn(User, 'findById').mockImplementation(() => ({ lean: async () => ({ ...admin }) }));
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
});
afterEach(() => { jest.restoreAllMocks(); });
afterAll(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});

describe('#332 paràmetres del llistat d\'usuaris', () => {
  it('sense paràmetres: tots els usuaris, primera pàgina de 20', () => {
    expect(parseAdminUserQuery({})).toEqual({ filter: {}, page: 1, limit: 20, skip: 0 });
  });

  it('cerca per nom o correu sense distingir majúscules i escapant els caràcters especials', () => {
    const { filter } = parseAdminUserQuery({ q: '  ann.a+1@ ' });
    const [{ $or }] = filter.$and;
    expect($or).toEqual([{ username: expect.any(RegExp) }, { email: expect.any(RegExp) }]);
    const pattern = $or[0].username;
    expect(pattern.flags).toBe('i');
    expect(pattern.test('ANN.A+1@example.cat')).toBe(true);
    expect(pattern.test('annXa+1@example.cat')).toBe(false); // el punt no és un comodí
    expect(pattern.test('anna11@example.cat')).toBe(false); // ni el + un quantificador
  });

  it.each([
    [{ status: 'blocked' }, { block: { $exists: true } }],
    [{ status: 'active' }, { block: { $exists: false } }],
    [{ role: 'admin' }, { role: 'admin' }],
    [{ role: 'user' }, { role: { $ne: 'admin' } }], // també els comptes antics sense role
  ])('el filtre %p és %p', (query, condition) => {
    expect(parseAdminUserQuery(query).filter).toEqual({ $and: [condition] });
  });

  it('combina els filtres i limita la mida de pàgina a 50', () => {
    const parsed = parseAdminUserQuery({ q: 'anna', status: 'blocked', role: 'user', page: '2', limit: '500' });
    expect(parsed.filter.$and).toHaveLength(3);
    expect(parsed).toMatchObject({ page: 2, limit: 50, skip: 50 });
  });

  it.each([
    ['un paràmetre desconegut', { sort: 'email' }],
    ['una cerca buida', { q: '   ' }],
    ['una cerca repetida', { q: ['anna', 'pau'] }],
    ['una cerca massa llarga', { q: 'x'.repeat(255) }],
    ['un objecte com a cerca', { q: { $ne: null } }],
    ['un estat desconegut', { status: 'deleted' }],
    ['un rol desconegut', { role: 'superadmin' }],
    ['una pàgina 0', { page: '0' }],
    ['un límit negatiu', { limit: '-1' }],
  ])('rebutja %s amb 400', (_label, query) => {
    expect(() => parseAdminUserQuery(query)).toThrow(expect.objectContaining({ status: 400 }));
  });
});

describe('#332 vista d\'un usuari al panell', () => {
  it('un usuari actiu', () => {
    expect(adminUserView({
      _id: USER_ID, username: 'Anna_1', email: 'anna@example.cat', role: 'user', createdAt: CREATED_AT,
      passwordHash: 'secret', sessionVersion: 3, googleSubject: 'sub',
    })).toEqual({
      id: USER_ID, username: 'Anna_1', email: 'anna@example.cat', role: 'user', status: 'active',
      block: null, createdAt: CREATED_AT.toISOString(),
    });
  });

  it('un usuari bloquejat, amb el motiu, quan i qui', () => {
    const view = adminUserView({
      _id: USER_ID, username: 'Anna_1', email: 'anna@example.cat', role: 'user', createdAt: CREATED_AT,
      block: { reason: 'Spam', at: BLOCKED_AT, by: ADMIN_ID },
    });
    expect(view).toMatchObject({ status: 'blocked', block: { reason: 'Spam', at: BLOCKED_AT.toISOString(), by: ADMIN_ID } });
  });

  it('un compte antic sense role ni username ni data de creació', () => {
    expect(adminUserView({ _id: USER_ID, email: 'antic@example.cat' }))
      .toMatchObject({ username: null, role: 'user', status: 'active', createdAt: null });
  });
});

describe('#332 GET /admin/users', () => {
  it('llista els usuaris, dels més nous als més antics, paginat i sense camps interns', async () => {
    const chain = findChain([{
      _id: USER_ID, username: 'Anna_1', email: 'anna@example.cat', role: 'user', createdAt: CREATED_AT,
      block: { reason: 'Spam', at: BLOCKED_AT, by: ADMIN_ID },
    }]);
    jest.spyOn(User, 'find').mockReturnValue(chain);
    jest.spyOn(User, 'countDocuments').mockResolvedValue(21);
    const res = await list('?status=blocked&page=2');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      items: [{
        id: USER_ID, username: 'Anna_1', email: 'anna@example.cat', role: 'user', status: 'blocked',
        block: { reason: 'Spam', at: BLOCKED_AT.toISOString(), by: ADMIN_ID }, createdAt: CREATED_AT.toISOString(),
      }],
      page: 2, limit: 20, total: 21,
    });
    expect(User.find).toHaveBeenCalledWith({ $and: [{ block: { $exists: true } }] });
    expect(User.countDocuments).toHaveBeenCalledWith({ $and: [{ block: { $exists: true } }] });
    // Mai es demanen les credencials ni els camps interns.
    expect(chain.select).toHaveBeenCalledWith('username email role block createdAt');
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(chain.skip).toHaveBeenCalledWith(20);
    expect(chain.limit).toHaveBeenCalledWith(20);
  });

  it('paràmetres invàlids: 400 sense consultar res', async () => {
    jest.spyOn(User, 'find');
    expect((await list('?status=deleted')).status).toBe(400);
    expect(User.find).not.toHaveBeenCalled();
  });

  it('un usuari normal no hi pot accedir: 403', async () => {
    admin.role = 'user';
    jest.spyOn(User, 'find');
    const res = await list();
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ADMIN_REQUIRED');
    expect(User.find).not.toHaveBeenCalled();
  });

  it('sense sessió: 401', async () => {
    expect((await request(app).get('/admin/users')).status).toBe(401);
  });
});
