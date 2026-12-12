import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import Session from '../src/models/Session.js';
import DeviceToken from '../src/models/DeviceToken.js';
import AccioModeracio, { MODERATION_ACTIONS } from '../src/models/AccioModeracio.js';
import Warning from '../src/models/Warning.js';
import { moderationEntry, parseModerationLogQuery } from '../src/domain/moderation.js';
import app from '../src/app.js';

// Registre d'accions de moderació (#324). Models simulats: cap connexió MongoDB. El mateix amb MongoDB real
// i la matriu de permisos de tots els endpoints són a tests/integration/moderation.integration.js.
const SECRET = 'caliu-test-only-secret-with-at-least-32-bytes';
const ADMIN_ID = '64b7f0c2a1b2c3d4e5f60718';
const TARGET_ID = '64b7f0c2a1b2c3d4e5f60719';
const ENTRY_ID = '64b7f0c2a1b2c3d4e5f60720';
const originalSecret = process.env.JWT_SECRET;
let users;
let entries;

const asAdmin = (req) => req.auth(jwt.sign({ jti: 'a'.repeat(64) }, SECRET, {
  algorithm: 'HS256', subject: ADMIN_ID, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
}), { type: 'bearer' });
const block = (body = { reason: '  Spam  ' }) => asAdmin(request(app).post(`/admin/users/${TARGET_ID}/block`).send(body));
const unblock = (body = { reason: 'Error de l’admin' }) => asAdmin(request(app).post(`/admin/users/${TARGET_ID}/unblock`).send(body));
const list = (query = '') => asAdmin(request(app).get(`/admin/moderation-actions${query}`));
const updated = (doc) => User.findOneAndUpdate.mockReturnValue({ lean: async () => doc });

// Simula la consulta encadenada find().sort().skip().limit().lean() i en desa els arguments.
function findChain(result) {
  const chain = {};
  for (const step of ['sort', 'skip', 'limit']) chain[step] = jest.fn(() => chain);
  chain.lean = async () => result;
  return chain;
}

beforeEach(() => {
  process.env.JWT_SECRET = SECRET;
  users = {
    [ADMIN_ID]: { _id: ADMIN_ID, username: 'Admin_1', preferences: [], role: 'admin', sessionVersion: 0 },
    [TARGET_ID]: { _id: TARGET_ID, username: 'Usuari_1', preferences: [], role: 'user', sessionVersion: 0 },
  };
  entries = [];
  jest.spyOn(User, 'findById').mockImplementation((id) => {
    const found = () => (users[String(id)] ? { ...users[String(id)] } : null);
    return { lean: async () => found(), select: () => ({ lean: async () => found() }) };
  });
  jest.spyOn(User, 'findOneAndUpdate').mockReturnValue({ lean: async () => null });
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(Session, 'deleteMany').mockResolvedValue({ deletedCount: 0 });
  jest.spyOn(DeviceToken, 'deleteMany').mockResolvedValue({ deletedCount: 0 });
  jest.spyOn(AccioModeracio, 'create').mockImplementation(async (data) => {
    const entry = { _id: ENTRY_ID, ...data };
    entries.push(entry);
    return entry;
  });
  jest.spyOn(AccioModeracio, 'deleteOne').mockImplementation(async ({ _id }) => {
    entries = entries.filter((entry) => entry._id !== _id);
    return { deletedCount: 1 };
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); });
afterAll(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});

describe('#324 model AccioModeracio', () => {
  const valid = { action: 'block', admin: ADMIN_ID, user: TARGET_ID, reason: 'Spam', at: new Date() };

  it('desa qui, a qui, quan i el motiu a la col·lecció accionsModeracio', () => {
    expect(AccioModeracio.collection.collectionName).toBe('accionsModeracio');
    expect(new AccioModeracio(valid).validateSync()).toBeUndefined();
    expect(MODERATION_ACTIONS).toEqual(['block', 'unblock', 'warning']);
  });

  it.each(['action', 'admin', 'user', 'reason', 'at'])('el camp %s és obligatori', (field) => {
    const { [field]: _omitted, ...rest } = valid;
    expect(new AccioModeracio(rest).validateSync()?.errors[field]).toBeDefined();
  });

  it('rebutja accions desconegudes i motius massa llargs', () => {
    expect(new AccioModeracio({ ...valid, action: 'ban' }).validateSync()?.errors.action).toBeDefined();
    // Fins a 1000 caràcters, el màxim del text d'un avís (#323).
    expect(new AccioModeracio({ ...valid, action: 'warning', reason: 'x'.repeat(1000) }).validateSync()).toBeUndefined();
    expect(new AccioModeracio({ ...valid, reason: 'x'.repeat(1001) }).validateSync()?.errors.reason).toBeDefined();
  });
});

describe('#324 cada acció queda registrada', () => {
  it('bloquejar registra l\'acció abans d\'aplicar-la, amb les mateixes dades que el bloqueig', async () => {
    updated({ ...users[TARGET_ID], block: { reason: 'Spam', at: new Date(), by: ADMIN_ID } });
    expect((await block()).status).toBe(200);
    expect(entries).toEqual([{
      _id: ENTRY_ID, action: 'block', admin: ADMIN_ID, user: TARGET_ID, reason: 'Spam', at: expect.any(Date),
    }]);
    expect(AccioModeracio.create.mock.invocationCallOrder[0]).toBeLessThan(User.findOneAndUpdate.mock.invocationCallOrder[0]);
    const { $set } = User.findOneAndUpdate.mock.calls[0][1];
    expect($set.block).toEqual({ reason: 'Spam', at: entries[0].at, by: ADMIN_ID });
  });

  it('desbloquejar també queda registrat, amb el seu motiu', async () => {
    updated(users[TARGET_ID]);
    expect((await unblock()).status).toBe(200);
    expect(entries).toEqual([expect.objectContaining({ action: 'unblock', reason: 'Error de l’admin', admin: ADMIN_ID })]);
  });

  it.each([
    ['ja bloquejat (409)', () => { users[TARGET_ID].block = { reason: 'x', at: new Date(), by: ADMIN_ID }; }, block, 409],
    ['un administrador (409)', () => { users[TARGET_ID].role = 'admin'; }, block, 409],
    ['inexistent (404)', () => { delete users[TARGET_ID]; }, block, 404],
    ['no bloquejat (409)', () => {}, unblock, 409],
  ])('si l\'acció no s\'aplica (%s), l\'entrada s\'esborra', async (_label, setup, action, status) => {
    setup();
    expect((await action()).status).toBe(status);
    expect(AccioModeracio.create).toHaveBeenCalledTimes(1);
    expect(AccioModeracio.deleteOne).toHaveBeenCalledWith({ _id: ENTRY_ID });
    expect(entries).toEqual([]);
  });

  it('si l\'actualització falla, l\'entrada s\'esborra i es respon 500', async () => {
    User.findOneAndUpdate.mockReturnValue({ lean: async () => { throw new Error('mongo caigut'); } });
    expect((await block()).status).toBe(500);
    expect(entries).toEqual([]);
  });

  it('si no es pot registrar, no es bloqueja', async () => {
    AccioModeracio.create.mockRejectedValue(new Error('mongo caigut'));
    expect((await block()).status).toBe(500);
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
    expect(Session.deleteMany).not.toHaveBeenCalled();
  });

  it('si l\'esborrat de l\'entrada falla, la resposta és la mateixa i només es registra el tipus d\'error', async () => {
    AccioModeracio.deleteOne.mockRejectedValue(Object.assign(new Error('mongodb://usuari:secret@host'), { name: 'MongoNetworkError' }));
    const res = await unblock();
    expect(res.status).toBe(409);
    expect(JSON.stringify(console.error.mock.calls)).toContain('MongoNetworkError');
    expect(JSON.stringify(console.error.mock.calls)).not.toContain('secret');
  });

  it.each([
    ['un motiu invàlid', () => block({ reason: ' ' }), 400],
    ['un id invàlid', () => asAdmin(request(app).post('/admin/users/x/block').send({ reason: 'Spam' })), 400],
    ['un usuari normal', () => { users[ADMIN_ID].role = 'user'; return block(); }, 403],
  ])('amb %s no s\'escriu res al registre', async (_label, action, status) => {
    expect((await action()).status).toBe(status);
    expect(AccioModeracio.create).not.toHaveBeenCalled();
  });
});

describe('#324 enviar un avís (#323) també queda registrat', () => {
  const warn = (body = { text: '  Recorda respectar les normes del xat  ' }) => asAdmin(
    request(app).post(`/users/${TARGET_ID}/warnings`).send(body),
  );
  beforeEach(() => {
    jest.spyOn(User, 'exists').mockImplementation(async ({ _id }) => (users[String(_id)] ? { _id } : null));
    jest.spyOn(Warning, 'create').mockImplementation(async (data) => ({ _id: 'avis', ...data }));
  });

  it('registra l\'avís, amb el text com a motiu, abans de crear-lo', async () => {
    expect((await warn()).status).toBe(201);
    expect(entries).toEqual([{
      _id: ENTRY_ID, action: 'warning', admin: ADMIN_ID, user: TARGET_ID,
      reason: 'Recorda respectar les normes del xat', at: expect.any(Date),
    }]);
    expect(AccioModeracio.create.mock.invocationCallOrder[0]).toBeLessThan(Warning.create.mock.invocationCallOrder[0]);
  });

  it('si no es pot crear l\'avís, l\'entrada s\'esborra i es respon 500', async () => {
    Warning.create.mockRejectedValue(new Error('mongo caigut'));
    expect((await warn()).status).toBe(500);
    expect(entries).toEqual([]);
  });

  it('si no es pot registrar, no s\'envia l\'avís', async () => {
    AccioModeracio.create.mockRejectedValue(new Error('mongo caigut'));
    expect((await warn()).status).toBe(500);
    expect(Warning.create).not.toHaveBeenCalled();
  });

  it.each([
    ['un destinatari inexistent', () => { delete users[TARGET_ID]; return warn(); }, 404],
    ['un text buit', () => warn({ text: '  ' }), 400],
    ['un usuari normal', () => { users[ADMIN_ID].role = 'user'; return warn(); }, 403],
  ])('amb %s no s\'escriu res al registre', async (_label, action, status) => {
    expect((await action()).status).toBe(status);
    expect(AccioModeracio.create).not.toHaveBeenCalled();
    expect(Warning.create).not.toHaveBeenCalled();
  });
});

describe('#324 paràmetres del registre', () => {
  it('per defecte, primera pàgina de 20 sense filtres', () => {
    expect(parseModerationLogQuery({}, MODERATION_ACTIONS)).toEqual({ filter: {}, page: 1, limit: 20, skip: 0 });
  });

  it('filtra per usuari i acció i limita la mida de pàgina a 50', () => {
    expect(parseModerationLogQuery({ userId: TARGET_ID.toUpperCase(), action: 'unblock', page: '3', limit: '500' }, MODERATION_ACTIONS))
      .toEqual({ filter: { user: new mongoose.Types.ObjectId(TARGET_ID), action: 'unblock' }, page: 3, limit: 50, skip: 100 });
  });

  it.each([
    [{ userId: 'x' }],
    [{ userId: [TARGET_ID, TARGET_ID] }],
    [{ userId: { $ne: null } }],
    [{ action: 'ban' }],
    [{ action: ['block', 'warning'] }],
    [{ page: '0' }],
    [{ limit: '-1' }],
    [{ sort: 'at' }],
  ])('rebutja %p amb 400', (query) => {
    expect(() => parseModerationLogQuery(query, MODERATION_ACTIONS)).toThrow(expect.objectContaining({ status: 400 }));
  });

  it('un element diu qui, a qui, quan i per què; un compte esborrat surt amb username null', () => {
    const at = new Date('2026-12-09T10:00:00Z');
    const entry = { _id: ENTRY_ID, action: 'block', admin: ADMIN_ID, user: TARGET_ID, reason: 'Spam', at, __v: 0 };
    expect(moderationEntry(entry, new Map([[ADMIN_ID, 'Admin_1']]))).toEqual({
      id: ENTRY_ID, action: 'block', reason: 'Spam', at: at.toISOString(),
      admin: { id: ADMIN_ID, username: 'Admin_1' }, user: { id: TARGET_ID, username: null },
    });
  });
});

describe('#324 GET /admin/moderation-actions', () => {
  it('llista del més recent al més antic, paginat, amb els usernames', async () => {
    const at = new Date('2026-12-09T10:00:00Z');
    const chain = findChain([{ _id: ENTRY_ID, action: 'block', admin: ADMIN_ID, user: TARGET_ID, reason: 'Spam', at }]);
    jest.spyOn(AccioModeracio, 'find').mockReturnValue(chain);
    jest.spyOn(AccioModeracio, 'countDocuments').mockResolvedValue(21);
    jest.spyOn(User, 'find').mockReturnValue({
      select: () => ({ lean: async () => [{ _id: ADMIN_ID, username: 'Admin_1' }, { _id: TARGET_ID, username: 'Usuari_1' }] }),
    });
    const res = await list(`?userId=${TARGET_ID}&page=2&limit=20`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      items: [{
        id: ENTRY_ID, action: 'block', reason: 'Spam', at: at.toISOString(),
        admin: { id: ADMIN_ID, username: 'Admin_1' }, user: { id: TARGET_ID, username: 'Usuari_1' },
      }],
      page: 2, limit: 20, total: 21,
    });
    // Un ObjectId nou, no el text de la consulta (#324, S5147).
    expect(AccioModeracio.find).toHaveBeenCalledWith({ user: new mongoose.Types.ObjectId(TARGET_ID) });
    expect(chain.sort).toHaveBeenCalledWith({ at: -1, _id: -1 });
    expect(chain.skip).toHaveBeenCalledWith(20);
    expect(chain.limit).toHaveBeenCalledWith(20);
  });

  it('un registre buit no consulta els usuaris', async () => {
    jest.spyOn(AccioModeracio, 'find').mockReturnValue(findChain([]));
    jest.spyOn(AccioModeracio, 'countDocuments').mockResolvedValue(0);
    jest.spyOn(User, 'find');
    const res = await list();
    expect(res.body).toEqual({ items: [], page: 1, limit: 20, total: 0 });
    expect(User.find).not.toHaveBeenCalled();
  });

  it('paràmetres invàlids: 400 sense consultar res', async () => {
    jest.spyOn(AccioModeracio, 'find');
    expect((await list('?userId=x')).status).toBe(400);
    expect(AccioModeracio.find).not.toHaveBeenCalled();
  });

  it('un usuari normal no el pot llegir: 403', async () => {
    users[ADMIN_ID].role = 'user';
    jest.spyOn(AccioModeracio, 'find');
    const res = await list();
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ADMIN_REQUIRED');
    expect(AccioModeracio.find).not.toHaveBeenCalled();
  });
});
