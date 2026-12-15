import { jest } from '@jest/globals';
import Event from '../src/models/Event.js';
import { auditEventCodes, initializeEventIndexes } from '../src/config/eventIndexes.js';

// #284: the unique index on the official code is created explicitly on startup, after checking there are no duplicates.
const aggregateReturning = (rows) => {
  const query = { allowDiskUse: jest.fn(() => Promise.resolve(rows)) };
  return jest.spyOn(Event, 'aggregate').mockReturnValue(query);
};

afterEach(() => jest.restoreAllMocks());

describe('#284 índex únic del codi oficial', () => {
  it('el model declara `code` obligatori, sense espais i amb un índex únic', () => {
    const code = Event.schema.path('code');
    expect(code.options).toMatchObject({ required: true, unique: true, trim: true });
    expect(Event.schema.indexes()).toContainEqual([{ code: 1 }, expect.objectContaining({ unique: true })]);
    expect(new Event({ code: '  2026043000411 ', title: 'x', startDate: new Date() }).code).toBe('2026043000411');
  });

  it('l\'auditoria agrupa per codi i només retorna els repetits', async () => {
    const aggregate = aggregateReturning([{ code: '2026043000411', count: 2 }]);
    await expect(auditEventCodes()).resolves.toEqual({ duplicateGroups: [{ code: '2026043000411', count: 2 }] });
    const [pipeline] = aggregate.mock.calls[0];
    expect(pipeline[0]).toEqual({ $group: { _id: '$code', count: { $sum: 1 } } });
    expect(pipeline[1]).toEqual({ $match: { count: { $gt: 1 } } });
  });

  it('sense duplicats, crea els índexs del model (també el de `code`)', async () => {
    aggregateReturning([]);
    const createIndexes = jest.spyOn(Event, 'createIndexes').mockResolvedValue();
    await expect(initializeEventIndexes()).resolves.toEqual({ duplicateGroups: [] });
    expect(createIndexes).toHaveBeenCalledTimes(1);
  });

  it('amb duplicats, no crea l\'índex i atura l\'arrencada amb un error clar', async () => {
    aggregateReturning([{ code: 'C1', count: 3 }, { code: 'C2', count: 2 }]);
    const createIndexes = jest.spyOn(Event, 'createIndexes').mockResolvedValue();
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(initializeEventIndexes()).rejects.toMatchObject({ name: 'EventDuplicatesFound' });
    expect(createIndexes).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith('Esdeveniments amb el codi repetit: 2 codis. Primers: C1 (3), C2 (2)');
  });
});
