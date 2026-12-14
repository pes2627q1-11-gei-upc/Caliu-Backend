import { jest } from '@jest/globals';
import { initializeEventReminderIndexes } from '../src/config/eventReminderIndexes.js';
import EventReminder from '../src/models/EventReminder.js';

// #404: migració dels recordatoris enviats, amb el model simulat. La prova amb MongoDB real és a
// tests/integration/eventReminders.integration.js.
describe('#404 initializeEventReminderIndexes', () => {
  let dropIndex;
  beforeEach(() => {
    jest.spyOn(EventReminder, 'updateMany').mockResolvedValue({ modifiedCount: 3 });
    jest.spyOn(EventReminder, 'createIndexes').mockResolvedValue();
    dropIndex = jest.spyOn(EventReminder.collection, 'dropIndex').mockResolvedValue({});
  });
  afterEach(() => jest.restoreAllMocks());

  it('marca els registres antics com del mateix dia, esborra l’índex antic i crea el nou', async () => {
    await initializeEventReminderIndexes();
    expect(EventReminder.updateMany).toHaveBeenCalledWith({ kind: { $exists: false } }, { $set: { kind: 'same_day' } });
    expect(dropIndex).toHaveBeenCalledWith('userId_1_eventId_1');
    expect(EventReminder.updateMany.mock.invocationCallOrder[0]).toBeLessThan(dropIndex.mock.invocationCallOrder[0]);
    expect(EventReminder.createIndexes).toHaveBeenCalledTimes(1);
  });

  it.each(['IndexNotFound', 'NamespaceNotFound'])('si ja no hi ha l’índex antic (%s), continua', async (codeName) => {
    dropIndex.mockRejectedValue(Object.assign(new Error('no index'), { codeName }));
    await expect(initializeEventReminderIndexes()).resolves.toBeUndefined();
    expect(EventReminder.createIndexes).toHaveBeenCalledTimes(1);
  });

  it('qualsevol altre error atura l’arrencada', async () => {
    dropIndex.mockRejectedValue(Object.assign(new Error('not authorized'), { codeName: 'Unauthorized' }));
    await expect(initializeEventReminderIndexes()).rejects.toThrow('not authorized');
    expect(EventReminder.createIndexes).not.toHaveBeenCalled();
  });
});
