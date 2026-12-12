import Achievement from '../src/models/Achievement.js';
import { catalog, seedAchievements } from '../src/domain/achievementCatalog.js';
import Follow from '../src/models/Follow.js';
import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import Event from '../src/models/Event.js';
import Interaction from '../src/models/Interaction.js';
import Session from '../src/models/Session.js';
import DeviceToken from '../src/models/DeviceToken.js';
import User from '../src/models/User.js';
import { EVENT_CATEGORIES } from '../src/domain/eventCategories.js';
import app from '../src/app.js';

const SECRET = 'caliu-test-only-secret-with-at-least-32-bytes';
const ID = '64b7f0c2a1b2c3d4e5f60718';
const OTHER_ID = '64b7f0c2a1b2c3d4e5f60719';
const originalSecret = process.env.JWT_SECRET;
const originalTtl = process.env.JWT_TTL_SECONDS;
let users;
let sessions;
let accessToken;
const clone = (value) => value && structuredClone(value);
function sign(id = ID) {
  const jti = randomBytes(32).toString('hex');
  sessions.set(jti, { userId: id, expiresAt: new Date(Date.now() + 3600000) });
  return jwt.sign({ jti }, SECRET, {
    subject: id, algorithm: 'HS256', issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
  });
}
const auth = (req, value = accessToken) => req.auth(value, { type: 'bearer' });

beforeEach(() => {
  process.env.JWT_SECRET = SECRET;
  process.env.JWT_TTL_SECONDS = '3600';
  users = Object.fromEntries([ID, OTHER_ID].map((id, index) => [id, {
    _id: id, email: `prova${index}@example.cat`, username: null, preferences: [], tokenVersion: 0,
    passwordHash: 'private-hash', role: 'internal', __v: 2,
  }]));
  sessions = new Map();
  accessToken = sign();
  jest.spyOn(User, 'findById').mockImplementation((id) => ({
    lean: async () => clone(users[id]),
  }));
  jest.spyOn(User, 'findOneAndUpdate').mockImplementation(async (filter, update) => {
    const user = users[filter._id];
    if (!user) return null;
    Object.assign(user, update.$set);
    return clone(user);
  });
  jest.spyOn(Session, 'exists').mockImplementation(async (filter) => {
    const session = sessions.get(filter.jti);
    return session && session.userId === String(filter.userId) && session.expiresAt > filter.expiresAt.$gt
      ? { _id: 'session' } : null;
  });
  jest.spyOn(Session, 'deleteOne').mockImplementation(async (filter) => {
    const session = sessions.get(filter.jti);
    if (!session || session.userId !== String(filter.userId)) return { deletedCount: 0 };
    sessions.delete(filter.jti);
    return { deletedCount: 1 };
  });
  jest.spyOn(DeviceToken, 'deleteMany').mockResolvedValue({ deletedCount: 0 }); // logout (#270)
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
  if (originalTtl === undefined) delete process.env.JWT_TTL_SECONDS;
  else process.env.JWT_TTL_SECONDS = originalTtl;
});

describe('#34 perfil propi', () => {
  it('retorna només camps públics del subject del token', async () => {
    const res = await auth(request(app).get(`/users/me?userId=${OTHER_ID}`));
    expect(res.status).toBe(200);
    // El rol intern 'internal' no és admin: surt com a 'user' (#321).
    expect(res.body).toEqual({ id: ID, email: users[ID].email, username: null, preferences: [], role: 'user' });
    expect(User.findById).toHaveBeenCalledWith(ID);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('actualitza i persisteix només el username propi', async () => {
    const other = clone(users[OTHER_ID]);
    const res = await auth(request(app).patch('/users/me').send({ username: '  Núria_42  ' }));
    expect(res.status).toBe(200);
    expect(res.body.username).toBe('Núria_42');
    expect(User.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: ID }, { $set: { username: 'Núria_42' } }, { new: true, runValidators: true },
    );
    expect((await auth(request(app).get('/users/me'))).body.username).toBe('Núria_42');
    expect(users[OTHER_ID]).toEqual(other);
  });

  it('retorna 409 si el nou username ja està ocupat, incloses majúscules', async () => {
    User.findOneAndUpdate.mockRejectedValue(Object.assign(new Error('E11000'), { code: 11000, keyPattern: { username: 1 } }));
    const res = await auth(request(app).patch('/users/me').send({ username: 'COMPARTIT' }));
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'El username ja està ocupat' });
  });

  it.each(['email', 'password', 'passwordHash', 'role', 'tokenVersion', '_id', 'id', 'userId', 'preferences', 'proximitatKm', '__v', '$set'])('rebutja mass assignment de %s', async (key) => {
    const before = clone(users);
    const res = await auth(request(app).patch('/users/me').send({ username: 'correcte', [key]: OTHER_ID }));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: expect.any(String) });
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
    expect(users).toEqual(before);
  });

  it.each([{}, [], { username: null }, { username: 42 }, { username: { $ne: null } },
    { username: '' }, { username: 'ab' }, { username: 'a'.repeat(31) }, { username: 'nom amb espais' },
    { username: '<script>' }])('valida username %#', async (body) => {
    expect((await auth(request(app).patch('/users/me').send(body))).status).toBe(400);
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it.each(['search', 'Search', 'SEARCH', 'search  '])('rebutja el username reservat %p (#355)', async (username) => {
    const res = await auth(request(app).patch('/users/me').send({ username }));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Aquest username està reservat; tria’n un altre' });
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('accepta noms que només contenen una paraula reservada', async () => {
    expect((await auth(request(app).patch('/users/me').send({ username: 'searcher' }))).status).toBe(200);
    expect((await auth(request(app).patch('/users/me').send({ username: 'mel' }))).status).toBe(200);
  });

  it('no exposa cap ruta per modificar un altre usuari', async () => {
    expect((await auth(request(app).patch(`/users/${OTHER_ID}`).send({ username: 'atac' }))).status).toBe(404);
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('#37 preferències', () => {
  it('consulta, substitueix, normalitza, deduplica i elimina les preferències pròpies', async () => {
    expect((await auth(request(app).get('/users/me/preferences'))).body).toEqual({ tags: [], preferences: [], proximitatKm: null });
    const res = await auth(request(app).put('/users/me/preferences').send({ preferences: [' Música ', 'música', 'Teatre', 'Mu\u0301sica'] }));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ tags: [], preferences: ['Música', 'Teatre'], proximitatKm: null });
    expect((await auth(request(app).get('/users/me/preferences'))).body).toEqual(res.body);
    expect((await auth(request(app).put('/users/me/preferences').send({ preferences: ['Arts'] }))).body).toEqual({ tags: [], preferences: ['Arts'], proximitatKm: null });
    expect((await auth(request(app).put('/users/me/preferences').send({ preferences: [] }))).body).toEqual({ tags: [], preferences: [], proximitatKm: null });
    expect((await auth(request(app).get('/users/me/preferences'))).body).toEqual({ tags: [], preferences: [], proximitatKm: null });
    expect(users[OTHER_ID].preferences).toEqual([]);
    expect(User.findOneAndUpdate).toHaveBeenLastCalledWith(
      { _id: ID }, { $set: { preferences: [] } }, { new: true, runValidators: true },
    );
  });

  it('accepta exactament totes les categories existents', async () => {
    const preferences = [...EVENT_CATEGORIES];
    const res = await auth(request(app).put('/users/me/preferences').send({ preferences }));
    expect(res.status).toBe(200);
    expect(res.body.preferences).toEqual(preferences);
  });

  it.each([{}, [], { preferences: null }, { preferences: 'Música' }, { preferences: [42] },
    { preferences: [{}] }, { preferences: ['Cinema'] }, { preferences: ['musica'] }, { preferences: [''] }, { preferences: ['   '] },
    { preferences: ['a'.repeat(51)] }, { preferences: ['a\nb'] }, { preferences: ['a\u200bb'] },
    { preferences: Array(31).fill('Música') }, { preferences: [], userId: OTHER_ID }, { proximitatKm: 10 }])('valida la llista %#', async (body) => {
    const res = await auth(request(app).put('/users/me/preferences').send(body));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: expect.any(String) });
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('#123 proximitatKm', () => {
  const put = (body) => auth(request(app).put('/users/me/preferences').send(body));

  it('desa, consulta i esborra el radi d\'activitat propi', async () => {
    const res = await put({ preferences: ['Teatre'], proximitatKm: 12.5 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ tags: [], preferences: ['Teatre'], proximitatKm: 12.5 });
    expect((await auth(request(app).get('/users/me/preferences'))).body).toEqual(res.body);
    expect((await put({ preferences: ['Teatre'], proximitatKm: null })).body).toEqual({ tags: [], preferences: ['Teatre'], proximitatKm: null });
    expect(users[OTHER_ID].proximitatKm).toBeUndefined();
  });

  it('manté el radi si només es canvien les categories', async () => {
    await put({ preferences: [], proximitatKm: 30 });
    const res = await put({ preferences: ['Arts'] });
    expect(res.body).toEqual({ tags: [], preferences: ['Arts'], proximitatKm: 30 });
    expect(User.findOneAndUpdate).toHaveBeenLastCalledWith(
      { _id: ID }, { $set: { preferences: ['Arts'] } }, { new: true, runValidators: true },
    );
  });

  it.each([0.1, 500])('accepta el límit %p', async (proximitatKm) => {
    const res = await put({ preferences: [], proximitatKm });
    expect(res.status).toBe(200);
    expect(res.body.proximitatKm).toBe(proximitatKm);
  });

  it.each([-1, 0, 0.09, 500.1, '5', true, {}, []])('rebutja proximitatKm %p', async (proximitatKm) => {
    const res = await put({ preferences: [], proximitatKm });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: expect.any(String) });
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('#38 logout', () => {
  it('invalida només A, conserva B i un altre usuari, i permet una sessió posterior', async () => {
    users[ID].username = 'Núria';
    users[ID].preferences = ['Teatre'];
    const secondSession = sign();
    const otherToken = sign(OTHER_ID);
    const res = await auth(request(app).post('/auth/logout'));
    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    expect(Session.deleteOne).toHaveBeenCalledWith({ userId: ID, jti: jwt.decode(accessToken).jti, expiresAt: { $gt: expect.any(Date) } });
    for (const old of [accessToken]) {
      expect((await auth(request(app).get('/users/me'), old)).status).toBe(401);
      expect((await auth(request(app).put('/users/me/preferences').send({ preferences: [] }), old)).status).toBe(401);
      expect((await auth(request(app).post('/auth/logout'), old)).status).toBe(401);
    }
    expect((await auth(request(app).get('/users/me'), secondSession)).status).toBe(200);
    const fresh = await auth(request(app).get('/users/me'), sign());
    expect((await auth(request(app).get('/users/me'), secondSession)).status).toBe(200);
    expect(fresh.status).toBe(200);
    expect(fresh.body).toMatchObject({ username: 'Núria', preferences: ['Teatre'] });
    expect((await auth(request(app).get('/users/me'), otherToken)).status).toBe(200);
  });

  it('un logout concurrent ja completat retorna 401', async () => {
    Session.deleteOne.mockResolvedValue({ deletedCount: 0 });
    expect((await auth(request(app).post('/auth/logout'))).status).toBe(401);
  });

  it('una fallada de persistència no anuncia un logout correcte', async () => {
    Session.deleteOne.mockRejectedValue(new Error('Mongo unavailable'));
    const res = await auth(request(app).post('/auth/logout'));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Error intern del servidor' });
    expect((await auth(request(app).get('/users/me'))).status).toBe(200);
  });
});

describe('protecció i errors comuns', () => {
  it.each([['get', '/users/me'], ['patch', '/users/me'], ['get', '/users/me/preferences'],
    ['put', '/users/me/preferences'], ['post', '/auth/logout']])('exigeix token a %s %s', async (method, path) => {
    expect((await request(app)[method](path)).status).toBe(401);
  });

  it.each([['patch', '/users/me', { username: 'nou' }],
    ['put', '/users/me/preferences', { preferences: ['Teatre'] }]])('gestiona errors i sessions obsoletes a %s %s', async (method, path, body) => {
    User.findOneAndUpdate.mockRejectedValueOnce(new Error('internal-secret'));
    const res = await auth(request(app)[method](path).send(body));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Error intern del servidor' });
    User.findOneAndUpdate.mockResolvedValueOnce(null);
    expect((await auth(request(app)[method](path).send(body))).status).toBe(401);
  });
});

describe('#185 alta de preferits', () => {
  const path = '/users/me/favorites';
  const eventId = '64b7f0c2a1b2c3d4e5f60720';

  beforeEach(() => {
    jest.spyOn(Event, 'exists').mockResolvedValue({ _id: eventId });
    jest.spyOn(Interaction, 'updateOne').mockResolvedValue({ upsertedCount: 1 });
  });

  it('exigeix autenticació i valida l’identificador abans de consultar Mongo', async () => {
    expect((await request(app).post(path).send({ eventId })).status).toBe(401);
    expect((await auth(request(app).post(path)).send({ eventId: 'invalid' })).status).toBe(400);
    expect(Event.exists).not.toHaveBeenCalled();
    expect(Interaction.updateOne).not.toHaveBeenCalled();
  });

  it('retorna 404 si l’esdeveniment no existeix', async () => {
    Event.exists.mockResolvedValueOnce(null);
    expect((await auth(request(app).post(path)).send({ eventId })).status).toBe(404);
    expect(Interaction.updateOne).not.toHaveBeenCalled();
  });

  it('retorna 204 tant si insereix com si el preferit ja existia', async () => {
    Interaction.updateOne.mockResolvedValueOnce({ upsertedCount: 1 })
      .mockResolvedValueOnce({ matchedCount: 1, upsertedCount: 0 });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await auth(request(app).post(path)).send({ eventId, userId: OTHER_ID });
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
    }
    expect(Interaction.updateOne).toHaveBeenCalledTimes(2);
    expect(Interaction.updateOne).toHaveBeenLastCalledWith(
      { userId: ID, type: 'favorite', eventId },
      { $setOnInsert: { createdAt: expect.any(Date), updatedAt: expect.any(Date), notificacionsActives: true } },
      { upsert: true, timestamps: false },
    );
  });

  it('accepta una alta concurrent i propaga altres errors de Mongo', async () => {
    Interaction.updateOne.mockRejectedValueOnce(Object.assign(new Error(), {
      code: 11000, keyPattern: { userId: 1, type: 1, eventId: 1 },
    })).mockRejectedValueOnce(new Error('Mongo unavailable'));
    expect((await auth(request(app).post(path)).send({ eventId })).status).toBe(204);
    expect((await auth(request(app).post(path)).send({ eventId })).status).toBe(500);
  });
});

describe('#166 baixa de preferits', () => {
  const eventId = '64b7f0c2a1b2c3d4e5f60720';
  const path = `/users/me/favorites/${eventId}`;

  beforeEach(() => {
    jest.spyOn(Interaction, 'deleteOne').mockResolvedValue({ deletedCount: 1 });
  });

  it('exigeix una sessió vàlida abans d’eliminar', async () => {
    expect((await request(app).delete(path)).status).toBe(401);
    expect((await auth(request(app).delete(path), 'invalid')).status).toBe(401);
    expect(Interaction.deleteOne).not.toHaveBeenCalled();
  });

  it('rebutja un identificador invàlid', async () => {
    expect((await auth(request(app).delete('/users/me/favorites/no-valid'))).status).toBe(400);
    expect(Interaction.deleteOne).not.toHaveBeenCalled();
  });

  it('elimina només el preferit de l’usuari autenticat i retorna 204 també en repetir', async () => {
    Interaction.deleteOne.mockResolvedValueOnce({ deletedCount: 1 })
      .mockResolvedValueOnce({ deletedCount: 0 });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await auth(request(app).delete(path).send({ userId: OTHER_ID }));
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
    }

    expect(Interaction.deleteOne.mock.calls).toEqual([
      [{ userId: ID, type: 'favorite', eventId }],
      [{ userId: ID, type: 'favorite', eventId }],
    ]);
  });

  it('propaga les fallades de persistència', async () => {
    Interaction.deleteOne.mockRejectedValueOnce(new Error('Mongo unavailable'));
    expect((await auth(request(app).delete(path))).status).toBe(500);
  });
});

describe('#151 guardats i activitat', () => {
  const eventId = '64b7f0c2a1b2c3d4e5f60720';
  const interactionId = '64b7f0c2a1b2c3d4e5f60721';
  const createdAt = new Date('2026-11-18T12:00:00Z');
  const doc = { _id: interactionId, eventId: { _id: eventId, title: 'Concert', __v: 0 }, createdAt };
  let lean;
  let sort;

  beforeEach(() => {
    lean = jest.fn().mockResolvedValue([doc, { eventId: null }]);
    sort = jest.fn().mockReturnValue({ populate: jest.fn().mockReturnValue({ lean }) });
    jest.spyOn(Interaction, 'find').mockReturnValue({ sort });
  });

  it.each([
    ['favorites', 'favorite', { id: eventId, title: 'Concert', isFavorite: true, notificacionsActives: true }],
    ['activity', 'attended', { id: interactionId, event: { id: eventId, title: 'Concert' }, attendedAt: createdAt.toISOString() }],
  ])('retorna només les interaccions pròpies a /%s', async (route, type, item) => {
    const res = await auth(request(app).get(`/users/me/${route}?userId=${OTHER_ID}`));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [item] });
    expect(Interaction.find).toHaveBeenCalledWith({ userId: ID, type });
    expect(sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
  });

  it.each(['favorites', 'activity'])('retorna una llista buida i exigeix sessió a /%s', async (route) => {
    const path = `/users/me/${route}`;
    expect((await request(app).get(path)).status).toBe(401);
    expect(Interaction.find).not.toHaveBeenCalled();
    lean.mockResolvedValueOnce([]);
    expect((await auth(request(app).get(path))).body).toEqual({ items: [] });
    lean.mockRejectedValueOnce(new Error('Mongo unavailable'));
    expect((await auth(request(app).get(path))).status).toBe(500);
  });
});

describe('#371 preferits d’un altre usuari', () => {
  const path = `/users/${OTHER_ID}/favorites`;
  const recent = { _id: '64b7f0c2a1b2c3d4e5f60722', title: 'Concert al Parc', startDate: new Date('2026-12-20T19:00:00Z'), __v: 0 };
  const older = { _id: '64b7f0c2a1b2c3d4e5f60723', title: 'Teatre', startDate: new Date('2026-12-10T19:00:00Z') };
  let lean;
  let sort;
  let populate;

  beforeEach(() => {
    jest.spyOn(User, 'exists').mockResolvedValue({ _id: OTHER_ID });
    lean = jest.fn().mockResolvedValue([
      { eventId: recent, notificacionsActives: false },
      { eventId: null }, // esdeveniment esborrat
      { eventId: older, notificacionsActives: true },
    ]);
    populate = jest.fn().mockReturnValue({ lean });
    sort = jest.fn().mockReturnValue({ populate });
    jest.spyOn(Interaction, 'find').mockReturnValue({ sort });
  });

  it('retorna els preferits de l’usuari, del més recent al més antic, en format Event', async () => {
    const res = await auth(request(app).get(path));
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ items: [
      { id: recent._id, title: 'Concert al Parc', startDate: '2026-12-20T19:00:00.000Z' },
      { id: older._id, title: 'Teatre', startDate: '2026-12-10T19:00:00.000Z' },
    ] });
    expect(User.exists).toHaveBeenCalledWith({ _id: OTHER_ID });
    expect(Interaction.find).toHaveBeenCalledWith({ userId: OTHER_ID, type: 'favorite' });
    expect(sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(populate).toHaveBeenCalledWith('eventId');
  });

  it('no exposa les alertes (privades) ni isFavorite, tampoc per a l’usuari mateix', async () => {
    for (const id of [OTHER_ID, ID]) {
      const res = await auth(request(app).get(`/users/${id}/favorites`));
      for (const item of res.body.items) {
        expect(item).not.toHaveProperty('notificacionsActives');
        expect(item).not.toHaveProperty('isFavorite');
      }
    }
    expect(Interaction.find).toHaveBeenLastCalledWith({ userId: ID, type: 'favorite' });
  });

  it('retorna una llista buida si no en té cap', async () => {
    lean.mockResolvedValueOnce([]);
    expect((await auth(request(app).get(path))).body).toEqual({ items: [] });
  });

  it('valida sessió, id i usuari abans de consultar els preferits', async () => {
    expect((await request(app).get(path)).status).toBe(401);
    const invalid = await auth(request(app).get('/users/no-es-un-id/favorites'));
    expect(invalid.status).toBe(400);
    expect(invalid.body).toEqual({ error: 'Identificador no vàlid' });
    User.exists.mockResolvedValueOnce(null);
    const missing = await auth(request(app).get(path));
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'Usuari no trobat' });
    expect(Interaction.find).not.toHaveBeenCalled();
  });

  it.each([
    ['comprovar l’usuari', () => User.exists.mockRejectedValueOnce(new Error('mongodb://user:secret@host'))],
    ['llegir els preferits', () => lean.mockRejectedValueOnce(new Error('mongodb://user:secret@host'))],
  ])('retorna 500 sense detalls si falla la BD en %s', async (_name, fail) => {
    fail();
    const res = await auth(request(app).get(path));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Error intern del servidor' });
  });

  it('/users/me/favorites continua sent la ruta pròpia, amb les alertes', async () => {
    const res = await auth(request(app).get('/users/me/favorites'));
    expect(res.body.items[0]).toMatchObject({ isFavorite: true, notificacionsActives: false });
    expect(User.exists).not.toHaveBeenCalled();
  });
});

describe('#287 les llistes personals conserven els esdeveniments arxivats', () => {
  const archived = {
    _id: '64b7f0c2a1b2c3d4e5f60724', title: 'Concert ja arxivat',
    endDate: new Date('2026-11-01T22:00:00Z'), archivedAt: new Date('2026-11-02T04:30:00Z'),
  };
  // Cadena de consulta que admet qualsevol ordre de sort/populate abans de lean().
  const interactionsQuery = (rows) => {
    const query = { sort: () => query, populate: () => query, lean: async () => rows };
    return query;
  };

  beforeEach(() => {
    jest.spyOn(User, 'exists').mockResolvedValue({ _id: OTHER_ID });
    jest.spyOn(Interaction, 'find').mockImplementation(() => interactionsQuery([
      { _id: '64b7f0c2a1b2c3d4e5f60725', eventId: archived, createdAt: new Date('2026-11-01T20:00:00Z') },
    ]));
  });

  it.each([
    ['els preferits propis', '/users/me/favorites', (body) => body.items[0]],
    ['els preferits d’un altre usuari', `/users/${OTHER_ID}/favorites`, (body) => body.items[0]],
    ['l’historial d’assistència', '/users/me/attended', (body) => body.items[0]],
    ['l’activitat', '/users/me/activity', (body) => body.items[0].event],
  ])('%s: hi surt l’arxivat, amb archivedAt', async (_name, path, pick) => {
    const res = await auth(request(app).get(path));
    expect(res.status).toBe(200);
    expect(pick(res.body)).toMatchObject({ id: archived._id, archivedAt: archived.archivedAt.toISOString() });
  });
});

describe('#168 historial d’assistència', () => {
  const path = '/users/me/attended';
  let populate;
  let lean;

  beforeEach(() => {
    lean = jest.fn().mockResolvedValue([]);
    populate = jest.fn().mockReturnValue({ lean });
    jest.spyOn(Interaction, 'find').mockReturnValue({ populate });
  });

  it('demana només assistències pròpies i esdeveniments acabats', async () => {
    const older = { _id: '64b7f0c2a1b2c3d4e5f60720', endDate: new Date('2026-10-15') };
    const newer = { _id: '64b7f0c2a1b2c3d4e5f60721', endDate: new Date('2026-11-01') };
    lean.mockResolvedValueOnce([{ eventId: older }, { eventId: null }, { eventId: newer }]);
    const before = Date.now();
    const res = await auth(request(app).get(`${path}?userId=${OTHER_ID}`));

    expect(res.status).toBe(200);
    expect(res.body.items.map(({ id }) => id)).toEqual([newer._id, older._id]);
    expect(Interaction.find).toHaveBeenCalledWith({ userId: ID, type: 'attended' });
    expect(populate).toHaveBeenCalledWith({ path: 'eventId', match: { endDate: { $lt: expect.any(Date) } } });
    const cutoff = populate.mock.calls[0][0].match.endDate.$lt.getTime();
    expect(cutoff).toBeGreaterThanOrEqual(before);
    expect(cutoff).toBeLessThanOrEqual(Date.now());
  });

  it('requereix sessió i retorna items buits si no hi ha resultats', async () => {
    expect((await request(app).get(path)).status).toBe(401);
    expect(Interaction.find).not.toHaveBeenCalled();
    const res = await auth(request(app).get(path));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
    lean.mockRejectedValueOnce(new Error('Mongo unavailable'));
    expect((await auth(request(app).get(path))).status).toBe(500);
  });
});

describe('#170 alertes dels preferits', () => {
  const eventId = '64b7f0c2a1b2c3d4e5f60720';
  const path = `/users/me/favorites/${eventId}`;

  beforeEach(() => {
    jest.spyOn(Interaction, 'updateOne').mockResolvedValue({ matchedCount: 1, modifiedCount: 0 });
  });

  it.each([false, true])('desa notificacionsActives=%s només al preferit propi', async (enabled) => {
    const res = await auth(request(app).patch(path)).send({ notificacionsActives: enabled, userId: OTHER_ID });
    expect(res.status).toBe(204);
    expect(Interaction.updateOne).toHaveBeenCalledWith(
      { userId: ID, type: 'favorite', eventId },
      { $set: { notificacionsActives: enabled } },
    );
  });

  it('conserva el valor false quan es torna a consultar el preferit', async () => {
    jest.spyOn(Interaction, 'find').mockReturnValue({
      sort: () => ({ populate: () => ({ lean: async () => [
        { eventId: { _id: eventId }, notificacionsActives: false },
      ] }) }),
    });
    const res = await auth(request(app).get('/users/me/favorites'));
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([{ id: eventId, isFavorite: true, notificacionsActives: false }]);
  });

  it('rebutja peticions sense sessió, amb ID invàlid o amb un valor no booleà', async () => {
    expect((await request(app).patch(path).send({ notificacionsActives: true })).status).toBe(401);
    expect((await auth(request(app).patch('/users/me/favorites/no-valid')).send({ notificacionsActives: true })).status).toBe(400);
    expect((await auth(request(app).patch(path)).send({ notificacionsActives: 'false' })).status).toBe(400);
    expect(Interaction.updateOne).not.toHaveBeenCalled();
  });

  it('retorna 404 si el preferit no existeix i 500 si falla la persistència', async () => {
    Interaction.updateOne.mockResolvedValueOnce({ matchedCount: 0 })
      .mockRejectedValueOnce(new Error('Mongo unavailable'));
    expect((await auth(request(app).patch(path)).send({ notificacionsActives: false })).status).toBe(404);
    expect((await auth(request(app).patch(path)).send({ notificacionsActives: false })).status).toBe(500);
  });
});

describe('#61 seguiment', () => {
  it.each(['post', 'delete'])('valida autenticació i destí amb %s', async (method) => {
    const route = (id) => request(app)[method](`/users/${id}/follow`);
    expect((await route(OTHER_ID)).status).toBe(401);
    expect((await auth(route(ID))).status).toBe(400);
    expect((await auth(route('invalid'))).status).toBe(400);
    jest.spyOn(User, 'exists').mockResolvedValue(null);
    expect((await auth(route(OTHER_ID))).status).toBe(404);
  });

  it('segueix i deixa de seguir només en la direcció demanada', async () => {
    jest.spyOn(User, 'exists').mockResolvedValue({ _id: OTHER_ID });
    jest.spyOn(Follow, 'updateOne').mockResolvedValue({});
    jest.spyOn(Follow, 'deleteOne').mockResolvedValue({});
    const relation = { follower: ID, followed: OTHER_ID };
    const path = `/users/${OTHER_ID}/follow`;
    expect((await auth(request(app).post(path))).status).toBe(204);
    expect(Follow.updateOne).toHaveBeenCalledWith(relation, { $setOnInsert: relation }, { upsert: true });
    expect((await auth(request(app).delete(path))).status).toBe(204);
    expect(Follow.deleteOne).toHaveBeenCalledWith(relation);
  });
});

describe('#178 perfil públic', () => {
  const path = '/users/N%C3%BAria';
  const lookup = (user) => jest.spyOn(User, 'findOne').mockReturnValue({
    collation: () => ({ select: () => ({ lean: async () => user }) }),
  });
  it('requereix sessió i distingeix usuaris inexistents', async () => {
    expect((await request(app).get(path)).status).toBe(401);
    lookup(null);
    expect((await auth(request(app).get(path))).status).toBe(404);
  });
  it('retorna exclusivament el DTO social amb assistències comunes', async () => {
    lookup({ ...users[OTHER_ID], username: 'Núria' });
    jest.spyOn(Interaction, 'distinct').mockResolvedValue(['event']);
    jest.spyOn(Event, 'distinct').mockResolvedValue(['event']);
    jest.spyOn(Interaction, 'countDocuments').mockResolvedValue(1);
    jest.spyOn(Follow, 'exists').mockResolvedValue({ _id: 'follow' });
    const res = await auth(request(app).get(path));
    expect(res.body).toEqual({ id: OTHER_ID, username: 'Núria', avatarUrl: null, sharedEventsCount: 1, isFollowing: true });
    expect(Event.distinct).toHaveBeenCalledWith('_id', { _id: { $in: ['event'] }, endDate: { $lt: expect.any(Date) } });
    expect(Interaction.countDocuments).toHaveBeenCalledWith({ userId: OTHER_ID, type: 'attended', eventId: { $in: ['event'] } });
  });
});

describe('#183 seguidors i seguits', () => {
  const THIRD_ID = '64b7f0c2a1b2c3d4e5f6071a';
  const GONE_ID = '64b7f0c2a1b2c3d4e5f6071b';
  const AVATAR = 'http://localhost:3000/users/64b7f0c2a1b2c3d4e5f6071a/avatar/3f2a';
  const relations = (rows) => {
    const chain = {
      sort: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      populate: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue(rows),
    };
    jest.spyOn(Follow, 'find').mockReturnValue(chain);
    return chain;
  };

  it.each([
    ['followers', 'followed', 'follower'],
    ['following', 'follower', 'followed'],
  ])('GET /users/:id/%s retorna només id, username i avatarUrl, del més recent al més antic', async (list, by, other) => {
    jest.spyOn(User, 'exists').mockResolvedValue({ _id: OTHER_ID });
    const chain = relations([
      { _id: 'f2', [other]: { _id: THIRD_ID, username: 'Núria', avatarUrl: AVATAR, email: 'privat@example.cat' } },
      { _id: 'f1', [other]: { _id: ID, username: 'jordi' } },
    ]);

    const res = await auth(request(app).get(`/users/${OTHER_ID}/${list}`));

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(User.exists).toHaveBeenCalledWith({ _id: OTHER_ID });
    expect(Follow.find).toHaveBeenCalledWith({ [by]: OTHER_ID });
    expect(chain.sort).toHaveBeenCalledWith({ _id: -1 });
    expect(chain.populate).toHaveBeenCalledWith({ path: other, select: 'username avatarUrl' });
    // #370: avatarUrl com a GET /users/search, null si no en té; mai el correu.
    expect(res.body).toEqual({
      items: [{ id: THIRD_ID, username: 'Núria', avatarUrl: AVATAR }, { id: ID, username: 'jordi', avatarUrl: null }],
      total: 2,
    });
  });

  it.each(['followers', 'following'])('retorna una llista buida amb total 0 (%s)', async (list) => {
    jest.spyOn(User, 'exists').mockResolvedValue({ _id: OTHER_ID });
    relations([]);

    const res = await auth(request(app).get(`/users/${OTHER_ID}/${list}`));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], total: 0 });
  });

  it('descarta comptes esborrats o sense username, i el total coincideix amb la llista', async () => {
    jest.spyOn(User, 'exists').mockResolvedValue({ _id: OTHER_ID });
    relations([
      { _id: 'f3', follower: null },
      { _id: 'f2', follower: { _id: GONE_ID } },
      { _id: 'f1', follower: { _id: THIRD_ID, username: 'Núria' } },
    ]);

    const res = await auth(request(app).get(`/users/${OTHER_ID}/followers`));

    expect(res.body).toEqual({ items: [{ id: THIRD_ID, username: 'Núria', avatarUrl: null }], total: 1 });
  });

  it('permet consultar les llistes pròpies', async () => {
    jest.spyOn(User, 'exists').mockResolvedValue({ _id: ID });
    relations([{ _id: 'f1', followed: { _id: OTHER_ID, username: 'marta' } }]);

    const res = await auth(request(app).get(`/users/${ID}/following`));

    expect(res.status).toBe(200);
    expect(Follow.find).toHaveBeenCalledWith({ follower: ID });
    expect(res.body.total).toBe(1);
  });

  it.each(['followers', 'following'])('valida sessió, id i usuari (%s)', async (list) => {
    const find = jest.spyOn(Follow, 'find');
    const route = (id) => request(app).get(`/users/${id}/${list}`);

    expect((await route(OTHER_ID)).status).toBe(401);
    expect((await route(OTHER_ID).auth('no-es-un-jwt', { type: 'bearer' })).status).toBe(401);
    const invalid = await auth(route('no-es-un-id'));
    expect(invalid.status).toBe(400);
    expect(invalid.body).toEqual({ error: 'Identificador no vàlid' });
    jest.spyOn(User, 'exists').mockResolvedValue(null);
    const missing = await auth(route(OTHER_ID));
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'Usuari no trobat' });
    expect(find).not.toHaveBeenCalled();
  });

  it('retorna 500 sense detalls interns si falla la BD', async () => {
    jest.spyOn(User, 'exists').mockResolvedValue({ _id: OTHER_ID });
    jest.spyOn(Follow, 'find').mockReturnValue({
      sort: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      populate: jest.fn().mockReturnThis(),
      lean: jest.fn().mockRejectedValue(new Error('mongodb://user:secret@host')),
    });

    const res = await auth(request(app).get(`/users/${OTHER_ID}/followers`));

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Error intern del servidor' });
  });

  it('indexa la llista de seguidors', () => {
    expect(Follow.schema.indexes()).toContainEqual([{ followed: 1, _id: -1 }, { background: true }]);
  });
});

describe('#59 assoliments', () => {
  it('inicialitza el catàleg amb upserts per id estable', async () => {
    const write = jest.spyOn(Achievement, 'bulkWrite').mockResolvedValue({});
    await seedAchievements();
    expect(write.mock.calls[0][0]).toHaveLength(6);
    expect(write.mock.calls[0][0][0].updateOne).toMatchObject({ filter: { _id: 'first-event' }, upsert: true });
  });
  it('calcula el progrés del compte i conserva els assoliments bloquejats', async () => {
    expect((await request(app).get('/achievements')).status).toBe(401);
    jest.spyOn(Achievement, 'find').mockReturnValue({ sort: () => ({ lean: async () => catalog }) });
    jest.spyOn(Interaction, 'distinct').mockResolvedValue(['event']);
    jest.spyOn(Event, 'distinct').mockResolvedValue(['event']);
    jest.spyOn(Interaction, 'countDocuments').mockResolvedValue(0);
    jest.spyOn(Follow, 'countDocuments').mockResolvedValue(12);
    jest.spyOn(Event, 'countDocuments').mockReturnValue({ collation: async () => 0 });
    const res = await auth(request(app).get('/achievements'));
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(6);
    expect(res.body.items[0]).toMatchObject({ id: 'first-event', progress: 1, unlocked: true });
    expect(res.body.items[1]).toMatchObject({ id: 'explorer', progress: 1, unlocked: false });
    expect(res.body.items[5]).toMatchObject({ id: 'social', progress: 5, unlocked: true });
  });
});
describe('#149 avatar', () => {
  const put = () => auth(request(app).put('/users/me/avatar'));
  it('rebutja peticions sense JWT, fitxers falsos i fitxers massa grans', async () => {
    expect((await request(app).put('/users/me/avatar')).status).toBe(401);
    expect((await put().attach('avatar', Buffer.from('fals'), 'foto.png')).status).toBe(400);
    expect((await put().attach('avatar', Buffer.alloc(2097153), 'foto.jpg')).status).toBe(413);
  });
  it('normalitza la foto, la substitueix i en serveix els bytes per URL', async () => {
    const { default: sharp } = await import('sharp');
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
    const update = jest.spyOn(User, 'updateOne').mockResolvedValue({ matchedCount: 1 });
    const res = await put().attach('avatar', png, 'foto.png');
    expect(res.status).toBe(200);
    const { avatarBytes, avatarUrl } = update.mock.calls[0][1].$set;
    expect(res.body).toEqual({ avatarUrl });
    expect((await sharp(avatarBytes).metadata()).format).toBe('jpeg');
    jest.spyOn(User, 'findOne').mockReturnValue({ select: async () => ({ avatarBytes }) });
    const image = await request(app).get(new URL(avatarUrl).pathname);
    expect(image.status).toBe(200);
    expect(image.body).toEqual(avatarBytes);
  });
});

it('rebutja una sessió anterior al reset encara que el document de sessió existeixi', async () => {
  users[ID].sessionVersion = 1;
  expect((await auth(request(app).get('/users/me'))).status).toBe(401);
});

// #270: registre dels tokens FCM dels dispositius per a les notificacions push. Col·lecció simulada en memòria.
describe('#270 dispositius per a les notificacions push', () => {
  const FCM_TOKEN = 'fA1b2C3d4E5:APA91bH-token_de_prova';
  let devices;
  const jtiOf = (value) => jwt.decode(value).jti;
  const register = (body, value = accessToken) => auth(request(app).put('/users/me/devices'), value).send(body);
  const unregister = (body, value = accessToken) => auth(request(app).delete('/users/me/devices'), value).send(body);

  beforeEach(() => {
    devices = [];
    jest.spyOn(DeviceToken, 'updateOne').mockImplementation(async ({ token }, { $set }, options = {}) => {
      const existing = devices.find((d) => d.token === token);
      if (existing) Object.assign(existing, $set);
      else if (options.upsert) devices.push({ token, ...$set });
      return { matchedCount: existing ? 1 : 0, upsertedCount: existing ? 0 : 1 };
    });
    jest.spyOn(DeviceToken, 'deleteOne').mockImplementation(async ({ token, userId }) => {
      const before = devices.length;
      devices = devices.filter((d) => !(d.token === token && String(d.userId) === String(userId)));
      return { deletedCount: before - devices.length };
    });
    jest.spyOn(DeviceToken, 'deleteMany').mockImplementation(async ({ userId, sessionJti }) => {
      const before = devices.length;
      devices = devices.filter((d) => !(String(d.userId) === String(userId) && d.sessionJti === sessionJti));
      return { deletedCount: before - devices.length };
    });
  });

  it('registra el token del dispositiu, lligat a l’usuari i a la sessió', async () => {
    const res = await register({ token: FCM_TOKEN, platform: 'android' });
    expect(res.status).toBe(204);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(devices).toEqual([{
      token: FCM_TOKEN, userId: ID, platform: 'android', sessionJti: jtiOf(accessToken), lastSeenAt: expect.any(Date),
    }]);
  });

  it('és idempotent: tornar-lo a registrar el renova sense duplicar-lo', async () => {
    await register({ token: FCM_TOKEN, platform: 'android' });
    const first = devices[0].lastSeenAt;
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await register({ token: FCM_TOKEN, platform: 'android' })).status).toBe(204);
    expect(devices).toHaveLength(1);
    expect(devices[0].lastSeenAt.getTime()).toBeGreaterThan(first.getTime());
  });

  it('si un altre usuari inicia sessió al mateix dispositiu, el token passa a ser seu', async () => {
    await register({ token: FCM_TOKEN, platform: 'android' });
    const other = sign(OTHER_ID);
    expect((await register({ token: FCM_TOKEN, platform: 'android' }, other)).status).toBe(204);
    expect(devices).toEqual([expect.objectContaining({ userId: OTHER_ID, sessionJti: jtiOf(other) })]);
  });

  it('un usuari pot tenir diversos dispositius', async () => {
    await register({ token: FCM_TOKEN, platform: 'android' });
    await register({ token: 'token-web-123', platform: 'web' });
    expect(devices.map((d) => [d.token, d.platform])).toEqual([[FCM_TOKEN, 'android'], ['token-web-123', 'web']]);
  });

  it('si dos registres del mateix token coincideixen, el segon actualitza el primer (E11000)', async () => {
    DeviceToken.updateOne.mockRejectedValueOnce(Object.assign(new Error('E11000'), { code: 11000 }));
    devices.push({ token: FCM_TOKEN, userId: OTHER_ID, platform: 'ios' });
    expect((await register({ token: FCM_TOKEN, platform: 'android' })).status).toBe(204);
    expect(devices).toEqual([expect.objectContaining({ userId: ID, platform: 'android' })]);
  });

  it.each([
    ['sense token', { platform: 'android' }],
    ['amb un token buit', { token: '', platform: 'android' }],
    ['amb espais al token', { token: 'token amb espais', platform: 'android' }],
    ['amb caràcters de control al token', { token: 'token\n', platform: 'android' }],
    ['amb un token massa llarg', { token: 'a'.repeat(4097), platform: 'android' }],
    ['amb un token que no és text', { token: { $ne: null }, platform: 'android' }],
    ['sense plataforma', { token: FCM_TOKEN }],
    ['amb una plataforma desconeguda', { token: FCM_TOKEN, platform: 'windows' }],
    ['amb camps de més', { token: FCM_TOKEN, platform: 'android', userId: OTHER_ID }],
  ])('rebutja el registre %s amb 400', async (_name, body) => {
    expect((await register(body)).status).toBe(400);
    expect(DeviceToken.updateOne).not.toHaveBeenCalled();
  });

  it('esborra el token del dispositiu i respon 204 encara que ja no hi fos', async () => {
    await register({ token: FCM_TOKEN, platform: 'android' });
    expect((await unregister({ token: FCM_TOKEN })).status).toBe(204);
    expect(devices).toEqual([]);
    expect((await unregister({ token: FCM_TOKEN })).status).toBe(204);
  });

  it('no deixa esborrar el token d’un altre usuari', async () => {
    await register({ token: FCM_TOKEN, platform: 'android' }, sign(OTHER_ID));
    expect((await unregister({ token: FCM_TOKEN })).status).toBe(204);
    expect(devices).toEqual([expect.objectContaining({ userId: OTHER_ID })]);
  });

  it('rebutja un esborrat sense token vàlid', async () => {
    expect((await unregister({})).status).toBe(400);
    expect((await unregister({ token: ['a'] })).status).toBe(400);
    expect(DeviceToken.deleteOne).not.toHaveBeenCalled();
  });

  it('el logout esborra només els tokens d’aquella sessió', async () => {
    const phone = sign();
    await register({ token: FCM_TOKEN, platform: 'android' }, phone);
    await register({ token: 'token-web-123', platform: 'web' });
    expect((await auth(request(app).post('/auth/logout'), phone)).status).toBe(204);
    expect(devices.map((d) => d.token)).toEqual(['token-web-123']);
  });

  it('exigeix una sessió vàlida', async () => {
    expect((await request(app).put('/users/me/devices').send({ token: FCM_TOKEN, platform: 'android' })).status).toBe(401);
    expect((await request(app).delete('/users/me/devices').send({ token: FCM_TOKEN })).status).toBe(401);
    expect(DeviceToken.updateOne).not.toHaveBeenCalled();
  });
});
