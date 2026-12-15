import { jest } from '@jest/globals';
import { loadTrigger } from './atlasLoader.js';

// #284: the Atlas trigger upsert by official code never creates duplicates.
// The DB is an in-memory collection with the same semantics as MongoDB for the trigger operations
// (updateOne with upsert, $set, $setOnInsert and $unset) and a unique index on `code`, like the Event model's.
// The test with real MongoDB is in tests/integration/eventUpsert.integration.js.

const matches = (doc, filter) => Object.entries(filter).every(([key, value]) => doc[key] === value);

class MemoryCollection {
  constructor(uniqueKey = null) {
    this.docs = [];
    this.uniqueKey = uniqueKey;
    this.nextId = 1;
  }

  insert(doc) {
    if (this.uniqueKey && this.docs.some((d) => d[this.uniqueKey] === doc[this.uniqueKey])) {
      throw Object.assign(new Error(`E11000 duplicate key: ${doc[this.uniqueKey]}`), { code: 11000 });
    }
    this.docs.push({ _id: this.nextId++, ...doc });
  }

  async updateOne(filter, update, { upsert = false } = {}) {
    const doc = this.docs.find((d) => matches(d, filter));
    if (doc) {
      const before = JSON.stringify(doc);
      Object.assign(doc, update.$set);
      for (const key of Object.keys(update.$unset ?? {})) delete doc[key];
      return { matchedCount: 1, modifiedCount: before === JSON.stringify(doc) ? 0 : 1, upsertedCount: 0 };
    }
    if (!upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
    this.insert({ ...filter, ...update.$setOnInsert, ...update.$set });
    return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
  }

  async bulkWrite(operations) {
    const totals = { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
    for (const { updateOne } of operations) {
      const result = await this.updateOne(updateOne.filter, updateOne.update, { upsert: updateOne.upsert });
      for (const key of Object.keys(totals)) totals[key] += result[key];
    }
    return totals;
  }

  async findOne(filter) {
    return this.docs.find((d) => matches(d, filter)) ?? null;
  }
}

const item = (n, extra = {}) => ({
  codi: `2026120${String(n).padStart(4, '0')}`, denominaci: `Concert ${n}`, latitud: '41.38', longitud: '2.17',
  data_inici: '2026-12-10T00:00:00.000', data_fi: '2026-12-10T00:00:00.000', ...extra,
});

// A DB shared between runs; each run gets its own API pages.
function createDatabase() {
  const collections = { esdeveniments: new MemoryCollection('code'), estatSincronitzacio: new MemoryCollection() };
  const operations = [];
  const sync = async (pages, when) => {
    jest.setSystemTime(new Date(when));
    const queue = [...pages];
    const context = {
      services: {
        get: (name) => (name === 'Caliu' ? {
          db: () => ({
            collection: (c) => {
              const col = collections[c];
              if (c !== 'esdeveniments') return col;
              return {
                bulkWrite: (ops, options) => {
                  operations.push(...ops);
                  return col.bulkWrite(ops, options);
                },
              };
            },
          }),
        } : null),
      },
      http: { get: async () => ({ statusCode: 200, headers: {}, body: { text: () => JSON.stringify(queue.shift() ?? []) } }) },
    };
    return loadTrigger(context).run();
  };
  return { events: collections.esdeveniments, operations, sync };
}

const codes = (events) => events.docs.map((d) => d.code).sort();

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'setTimeout'] });
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('#284 upsert per codi oficial: sense duplicats', () => {
  it('tornar a sincronitzar les mateixes dades no crea cap document nou', async () => {
    const db = createDatabase();
    const page = [item(1), item(2), item(3)];

    expect(await db.sync([page], '2026-12-04T04:00:00Z')).toMatchObject({ nous_inserits: 3, actualitzats: 0 });
    const second = await db.sync([page], '2026-12-05T04:00:00Z');

    expect(second).toMatchObject({ status: 'success', esdeveniments_processats: 3, nous_inserits: 0, actualitzats: 3 });
    expect(db.events.docs).toHaveLength(3);
    expect(codes(db.events)).toEqual(['20261200001', '20261200002', '20261200003']);
  });

  it('un acte repetit s\'actualitza al mateix document: mateix _id i createdAt, dades i updatedAt nous', async () => {
    const db = createDatabase();
    await db.sync([[item(1, { entrades: '10 €' })]], '2026-12-04T04:00:00Z');
    const [before] = db.events.docs.map((d) => ({ ...d }));

    await db.sync([[item(1, { denominaci: 'Concert de Nadal', entrades: 'Consultar condicions' })]], '2026-12-05T04:00:00Z');

    expect(db.events.docs).toHaveLength(1);
    const [after] = db.events.docs;
    expect(after._id).toBe(before._id);
    expect(after.title).toBe('Concert de Nadal');
    expect(after.createdAt).toEqual(new Date('2026-12-04T04:00:00Z'));
    expect(after.updatedAt).toEqual(new Date('2026-12-05T04:00:00Z'));
    expect(after).not.toHaveProperty('price'); // the price has disappeared from the source: it is removed, the old one
                                               // is not kept
  });

  it('el mateix codi dues vegades a la descàrrega (també entre pàgines) es desa un sol cop, amb l\'última versió', async () => {
    const db = createDatabase();
    const firstPage = [...Array.from({ length: 999 }, (_, i) => item(i + 10)), item(1, { denominaci: 'Primera' })];
    const result = await db.sync([firstPage, [item(1, { denominaci: 'Última' })]], '2026-12-04T04:00:00Z');

    expect(result.saltats).toEqual({ codi_duplicat: 1 });
    expect(db.events.docs.filter((d) => d.code === '20261200001')).toHaveLength(1);
    expect(db.events.docs.find((d) => d.code === '20261200001').title).toBe('Última');
    expect(db.events.docs).toHaveLength(1000);
  });

  it('un codi amb espais és el mateix codi', async () => {
    const db = createDatabase();
    await db.sync([[item(1)]], '2026-12-04T04:00:00Z');
    await db.sync([[item(1, { codi: ' 20261200001 ' })]], '2026-12-05T04:00:00Z');
    expect(codes(db.events)).toEqual(['20261200001']);
  });

  it('la identitat és el codi: dos actes amb el mateix títol i codis diferents són dos documents', async () => {
    const db = createDatabase();
    await db.sync([[item(1, { denominaci: 'Cantada d\'havaneres' }), item(2, { denominaci: 'Cantada d\'havaneres' })]],
      '2026-12-04T04:00:00Z');
    expect(db.events.docs).toHaveLength(2);
  });

  it('cada operació filtra només pel codi i fa upsert, així que canviar qualsevol altre camp no crea un document nou', async () => {
    const db = createDatabase();
    await db.sync([[item(1), item(2, { latitud: '41.98', longitud: '2.82', entrades: '5 €' })]], '2026-12-04T04:00:00Z');

    expect(db.operations).toHaveLength(2);
    for (const { updateOne } of db.operations) {
      expect(Object.keys(updateOne.filter)).toEqual(['code']);
      expect(updateOne.upsert).toBe(true);
      expect(updateOne.update.$set.code).toBe(updateOne.filter.code);
      expect(updateOne.update.$setOnInsert).toEqual({ createdAt: expect.any(Date) });
    }
  });

  it('l\'índex únic rebutja un segon document amb el mateix codi (com el de MongoDB)', () => {
    const events = new MemoryCollection('code');
    events.insert({ code: 'C1' });
    expect(() => events.insert({ code: 'C1' })).toThrow(/E11000/);
  });
});
