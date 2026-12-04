import mongoose from 'mongoose';
import { jest } from '@jest/globals';
import Event from '../../src/models/Event.js';
import { initializeEventIndexes } from '../../src/config/eventIndexes.js';
import { loadTrigger } from '../atlasLoader.js';

// #284: l'upsert per codi oficial del trigger d'Atlas amb la semàntica real de MongoDB (driver, índex únic,
// execucions simultànies). S'executa a part, amb una instància efímera:
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017/caliu_events_integration_test \
//     npm test -- --runInBand --testRegex='eventUpsert.integration.js$'
// Opt-in explícit i destí restringit: mai es reutilitza MONGO_URI ni es llegeix .env.
const uri = process.env.TEST_MONGO_URI;
if (!uri) throw new Error('Cal TEST_MONGO_URI amb una instància MongoDB efímera de test');
const destination = new URL(uri);
if (destination.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(destination.hostname)
  || destination.pathname !== '/caliu_events_integration_test' || destination.username || destination.password
  || destination.search) {
  throw new Error('TEST_MONGO_URI ha d’apuntar a localhost/caliu_events_integration_test sense credencials ni opcions');
}

const item = (n, extra = {}) => ({
  codi: `2026120${String(n).padStart(4, '0')}`, denominaci: `Concert ${n}`, latitud: '41.38', longitud: '2.17',
  data_inici: '2099-12-10T00:00:00.000', data_fi: '2099-12-10T00:00:00.000', ...extra,
});

// El context d'Atlas apunta a la BD de test; l'API de la Generalitat retorna `pages`.
function trigger(pages) {
  const queue = [...pages];
  const { db } = mongoose.connection;
  return loadTrigger({
    services: { get: (name) => (name === 'Caliu' ? { db: () => ({ collection: (c) => db.collection(c) }) } : null) },
    http: { get: async () => ({ statusCode: 200, headers: {}, body: { text: () => JSON.stringify(queue.shift() ?? []) } }) },
  });
}

const duplicateCodes = () => Event.aggregate([
  { $group: { _id: '$code', count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } },
]);

beforeAll(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
}, 15000);
beforeEach(async () => {
  await mongoose.connection.db.dropDatabase();
  await initializeEventIndexes();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

describe('#284 upsert per codi oficial amb MongoDB real', () => {
  it('initializeEventIndexes crea l’índex únic de `code`', async () => {
    const indexes = await Event.collection.indexes();
    expect(indexes).toContainEqual(expect.objectContaining({ key: { code: 1 }, unique: true }));
  });

  it('dues sincronitzacions amb les mateixes dades deixen un document per codi, amb el mateix _id', async () => {
    const page = Array.from({ length: 50 }, (_, i) => item(i + 1));
    expect(await trigger([page]).run()).toMatchObject({ nous_inserits: 50 });
    const firstIds = (await Event.find().sort({ code: 1 }).lean()).map((d) => String(d._id));

    // Una execució manual el mateix dia (force), amb un títol canviat.
    page[0] = item(1, { denominaci: 'Concert de Nadal' });
    expect(await trigger([page]).run({ force: true })).toMatchObject({ nous_inserits: 0 });

    const docs = await Event.find().sort({ code: 1 }).lean();
    expect(docs).toHaveLength(50);
    expect(docs.map((d) => String(d._id))).toEqual(firstIds);
    expect(docs[0].title).toBe('Concert de Nadal');
    expect(await duplicateCodes()).toEqual([]);
  });

  it('dues sincronitzacions alhora no creen duplicats', async () => {
    const page = Array.from({ length: 300 }, (_, i) => item(i + 1));
    const results = await Promise.all([trigger([page]).run({ force: true }), trigger([page]).run({ force: true })]);

    expect(results.map((r) => r.status)).toEqual(['success', 'success']);
    expect(await Event.countDocuments()).toBe(300);
    expect(await duplicateCodes()).toEqual([]);
  });

  it('el mateix codi repetit a la descàrrega es desa un sol cop', async () => {
    await trigger([[item(1, { denominaci: 'Primera' }), item(2), item(1, { denominaci: 'Última' })]]).run();
    const repeated = await Event.find({ code: '20261200001' }).lean();
    expect(repeated).toHaveLength(1);
    expect(repeated[0].title).toBe('Última');
  });

  it('l’índex rebutja un segon document amb el mateix codi, encara que s’insereixi directament', async () => {
    await trigger([[item(1)]]).run();
    await expect(Event.collection.insertOne({ code: '20261200001', title: 'Duplicat' }))
      .rejects.toMatchObject({ code: 11000 });
  });

  it('si la BD ja té codis repetits, l’arrencada s’atura sense crear l’índex', async () => {
    await mongoose.connection.db.dropDatabase();
    await Event.collection.insertMany([{ code: 'C1', title: 'a' }, { code: 'C1', title: 'b' }, { code: 'C2', title: 'c' }]);
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(initializeEventIndexes()).rejects.toMatchObject({ name: 'EventDuplicatesFound' });
    expect(logged).toHaveBeenCalledWith('Esdeveniments amb el codi repetit: 1 codis. Primers: C1 (2)');
    const indexes = await Event.collection.indexes();
    expect(indexes.some((index) => index.key.code)).toBe(false);
  });
});
