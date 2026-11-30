import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import Session from '../src/models/Session.js';
import User, { USERNAME_COLLATION } from '../src/models/User.js';
import { parseUserSearch } from '../src/domain/userSearch.js';
import app from '../src/app.js';

// #356: tests d'API de GET /users/search (#355). Només dades sintètiques i models simulats: cap MongoDB.
// El User.find simulat aplica de debò el filtre, l'ordre i la paginació, i retorna els documents sencers
// (amb correu i hash) per comprovar que el controlador només n'exposa el DTO públic.
const SECRET = 'caliu-test-only-secret-with-at-least-32-bytes';
const ME = '64b7f0c2a1b2c3d4e5f60700';
const JTI = 'c'.repeat(64);
const originalSecret = process.env.JWT_SECRET;
const originalTtl = process.env.JWT_TTL_SECONDS;

const NAMES = ['Anna', 'MariAnna', 'pere.anna', 'ANNALISA', 'joan_42', 'Àngel', 'Xavi', 'a.b', 'axb'];
let users;

function token(secret = SECRET) {
  return jwt.sign({ jti: JTI, sessionVersion: 0 }, secret, {
    algorithm: 'HS256', subject: ME, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
  });
}
const search = (query, value = token()) => {
  const req = request(app).get('/users/search').query(query);
  return value === null ? req : req.auth(value, { type: 'bearer' });
};

function matches(user, filter) {
  return String(user._id) !== String(filter._id.$ne) && filter.username.test(user.username);
}
const byUsername = (a, b) => a.username.localeCompare(b.username, 'ca', { sensitivity: 'accent' })
  || a._id.localeCompare(b._id);

function fakeFind(filter) {
  const options = {};
  const query = {
    collation: (value) => Object.assign(query, { collationValue: value }),
    sort: (value) => Object.assign(query, { sortValue: value }),
    skip: (value) => { options.skip = value; return query; },
    limit: (value) => { options.limit = value; return query; },
    select: () => query,
    lean: async () => users.filter((user) => matches(user, filter)).sort(byUsername)
      .slice(options.skip, options.skip + options.limit).map((user) => structuredClone(user)),
  };
  return query;
}

beforeEach(() => {
  process.env.JWT_SECRET = SECRET;
  process.env.JWT_TTL_SECONDS = '3600';
  // L'usuari autenticat es diu "Anna": coincideix amb "anna" però no ha de sortir mai als resultats.
  users = NAMES.map((username, index) => ({
    _id: index === 0 ? ME : `64b7f0c2a1b2c3d4e5f607${String(index).padStart(2, '0')}`,
    username, email: `privat${index}@example.cat`, passwordHash: 'private-hash', sessionVersion: 0,
    preferences: ['Música'], ...(username === 'MariAnna' ? { avatarUrl: 'http://localhost:3000/users/x/avatar/1' } : {}),
  }));
  jest.spyOn(User, 'findById').mockImplementation((id) => ({
    lean: async () => structuredClone(users.find((user) => user._id === id)),
  }));
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(User, 'find').mockImplementation(fakeFind);
  jest.spyOn(User, 'countDocuments').mockImplementation(async (filter) =>
    users.filter((user) => matches(user, filter)).length);
  jest.spyOn(User, 'findOne');
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
  if (originalTtl === undefined) delete process.env.JWT_TTL_SECONDS;
  else process.env.JWT_TTL_SECONDS = originalTtl;
});

const usernames = (res) => res.body.items.map((item) => item.username);

describe('#356 cerca d’usuaris: resultats', () => {
  it('troba coincidències parcials sense distingir majúscules, en ordre alfabètic', async () => {
    const res = await search({ q: 'ANNA' });
    expect(res.status).toBe(200);
    expect(usernames(res)).toEqual(['ANNALISA', 'MariAnna', 'pere.anna']);
    expect(res.body).toMatchObject({ page: 1, limit: 20, total: 3 });
  });

  it('no inclou mai l’usuari que fa la cerca', async () => {
    const res = await search({ q: 'anna' });
    expect(res.body.items.map((item) => item.id)).not.toContain(ME);
    expect(User.find.mock.calls[0][0]._id).toEqual({ $ne: ME });
  });

  it('només exposa el DTO públic: id, username i avatarUrl (RNF-12)', async () => {
    const res = await search({ q: 'anna' });
    for (const item of res.body.items) expect(Object.keys(item).sort()).toEqual(['avatarUrl', 'id', 'username']);
    expect(JSON.stringify(res.body)).not.toMatch(/privat|private-hash|Música|sessionVersion/);
    expect(res.body.items.find((item) => item.username === 'MariAnna').avatarUrl)
      .toBe('http://localhost:3000/users/x/avatar/1');
    expect(res.body.items.find((item) => item.username === 'ANNALISA').avatarUrl).toBeNull();
  });

  it('retorna una llista buida amb total 0 si no hi ha coincidències', async () => {
    const res = await search({ q: 'zzz' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], page: 1, limit: 20, total: 0 });
  });

  it('busca el text literalment: un punt no és un comodí', async () => {
    const res = await search({ q: 'a.b' });
    expect(usernames(res)).toEqual(['a.b']);
  });

  it('ignora els espais del voltant i distingeix els accents', async () => {
    expect(usernames(await search({ q: '  àn  ' }))).toEqual(['Àngel']);
    expect(usernames(await search({ q: 'ang' }))).toEqual([]);
  });

  it('ordena amb la col·lació catalana i desempata per _id', async () => {
    await search({ q: 'anna' });
    const query = User.find.mock.results[0].value;
    expect(query.collationValue).toEqual(USERNAME_COLLATION);
    expect(query.sortValue).toEqual({ username: 1, _id: 1 });
  });

  it('no confon /users/search amb el perfil públic d’un usuari anomenat "search"', async () => {
    await search({ q: 'anna' });
    expect(User.findOne).not.toHaveBeenCalled();
  });
});

describe('#356 cerca d’usuaris: paginació', () => {
  it('pagina amb page i limit, i total compta totes les coincidències', async () => {
    const first = await search({ q: 'anna', limit: '2' });
    expect(usernames(first)).toEqual(['ANNALISA', 'MariAnna']);
    expect(first.body).toMatchObject({ page: 1, limit: 2, total: 3 });

    const second = await search({ q: 'anna', page: '2', limit: '2' });
    expect(usernames(second)).toEqual(['pere.anna']);
    expect(second.body).toMatchObject({ page: 2, limit: 2, total: 3 });
  });

  it('una pàgina més enllà dels resultats retorna una llista buida', async () => {
    const res = await search({ q: 'anna', page: '5', limit: '2' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], page: 5, limit: 2, total: 3 });
  });

  it('limita el limit a 50', async () => {
    const res = await search({ q: 'an', limit: '999' });
    expect(res.status).toBe(200);
    expect(res.body.limit).toBe(50);
  });

  it.each(['0', '-1', '1.5', 'abc', '', '1e2'])('rebutja %p com a page i com a limit amb 400', async (value) => {
    for (const name of ['page', 'limit']) {
      const res = await search({ q: 'anna', [name]: value });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(`Paràmetre "${name}" invàlid (enter >= 1)`);
    }
    expect(User.find).not.toHaveBeenCalled();
  });
});

describe('#356 cerca d’usuaris: validació de q', () => {
  it.each([
    ['absent', {}],
    ['buit', { q: '' }],
    ['només espais', { q: '   ' }],
    ['d’un caràcter', { q: 'a' }],
    ['de més de 30 caràcters', { q: 'a'.repeat(31) }],
    ['amb un espai intern', { q: 'an na' }],
    ['amb caràcters de regex', { q: '.*' }],
    ['amb un operador de MongoDB', { q: '$ne' }],
  ])('rebutja q %s amb 400', async (_name, query) => {
    const res = await search(query);
    expect(res.status).toBe(400);
    expect(Object.keys(res.body)).toEqual(['error']);
    expect(User.find).not.toHaveBeenCalled();
  });

  it('rebutja q repetit (?q=a&q=b) amb 400', async () => {
    const res = await request(app).get('/users/search?q=an&q=jo').auth(token(), { type: 'bearer' });
    expect(res.status).toBe(400);
  });

  it('rebutja paràmetres desconeguts amb 400', async () => {
    const res = await search({ q: 'anna', email: 'privat1@example.cat' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Paràmetres de cerca no vàlids');
  });

  it('accepta exactament 2 i 30 caràcters', async () => {
    expect((await search({ q: 'an' })).status).toBe(200);
    expect((await search({ q: 'a'.repeat(30) })).status).toBe(200);
  });
});

describe('#356 cerca d’usuaris: autenticació i errors', () => {
  it('rebutja la cerca sense JWT amb 401', async () => {
    const res = await search({ q: 'anna' }, null);
    expect(res.status).toBe(401);
    expect(User.find).not.toHaveBeenCalled();
  });

  it('rebutja un JWT signat amb una altra clau amb 401', async () => {
    const res = await search({ q: 'anna' }, token('una-altra-clau-que-no-es-la-del-servidor-32b'));
    expect(res.status).toBe(401);
    expect(User.find).not.toHaveBeenCalled();
  });

  it('rebutja una sessió revocada amb 401', async () => {
    Session.exists.mockResolvedValue(null);
    const res = await search({ q: 'anna' });
    expect(res.status).toBe(401);
    expect(User.find).not.toHaveBeenCalled();
  });

  it('no deixa la resposta a la memòria cau', async () => {
    const res = await search({ q: 'anna' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('si falla MongoDB, respon 500 sense detalls interns', async () => {
    User.countDocuments.mockRejectedValue(new Error('Mongo unavailable: mongodb://user:pass@host'));
    const res = await search({ q: 'anna' });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Error intern del servidor' });
  });
});

describe('#356 parseUserSearch', () => {
  it('normalitza a NFC i construeix un patró literal sense distingir majúscules', () => {
    const parsed = parseUserSearch({ q: 'Àn' }); // "À" descompost
    expect(parsed).toMatchObject({ page: 1, limit: 20, skip: 0 });
    expect(parsed.pattern.flags).toBe('i');
    expect(parsed.pattern.test('Àngel')).toBe(true);
  });

  it('calcula el skip a partir de page i limit', () => {
    expect(parseUserSearch({ q: 'an', page: '3', limit: '10' })).toMatchObject({ page: 3, limit: 10, skip: 20 });
  });
});
