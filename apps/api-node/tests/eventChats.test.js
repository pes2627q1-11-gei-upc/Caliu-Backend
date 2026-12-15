import { jest } from '@jest/globals';
import mongoose from 'mongoose';
import Event from '../src/models/Event.js';
import XatEsdeveniment from '../src/models/XatEsdeveniment.js';
import {
  createMissingEventChats, EVENT_CHATS_RUN_UTC, scheduleDailyEventChats,
} from '../src/jobs/eventChats.js';

// #252: model XatEsdeveniment i creació de la sala de cada esdeveniment. Models simulats, cap MongoDB.
const NOW = new Date('2026-12-01T10:00:00Z');
const HOUR = 60 * 60 * 1000;
const eventA = new mongoose.Types.ObjectId();
const eventB = new mongoose.Types.ObjectId();

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('#252 model XatEsdeveniment', () => {
  it('desa les sales a xatsEsdeveniment, una per esdeveniment', () => {
    expect(XatEsdeveniment.collection.name).toBe('xatsEsdeveniment');
    expect(new XatEsdeveniment({}).validateSync().errors.eventId).toBeDefined();
    expect(new XatEsdeveniment({ eventId: eventA }).validateSync()).toBeUndefined();
    expect(XatEsdeveniment.schema.indexes()).toContainEqual([{ eventId: 1 }, expect.objectContaining({ unique: true })]);
    expect(XatEsdeveniment.schema.path('eventId').options.ref).toBe('Event');
  });
});

describe('#252 createMissingEventChats', () => {
  beforeEach(() => {
    jest.spyOn(Event, 'aggregate').mockResolvedValue([{ _id: eventA }, { _id: eventB }]);
    jest.spyOn(XatEsdeveniment, 'bulkWrite').mockResolvedValue({ upsertedCount: 2 });
  });

  it('busca els esdeveniments no acabats sense sala i en crea la sala amb un upsert per eventId', async () => {
    await expect(createMissingEventChats(NOW)).resolves.toEqual({ created: 2 });
    const [pipeline] = Event.aggregate.mock.calls[0];
    expect(pipeline[0]).toEqual({ $match: { endDate: { $gte: NOW } } });
    expect(pipeline[1].$lookup).toMatchObject({ from: 'xatsEsdeveniment', localField: '_id', foreignField: 'eventId' });
    expect(pipeline[2]).toEqual({ $match: { xat: { $size: 0 } } });
    expect(XatEsdeveniment.bulkWrite).toHaveBeenCalledWith([eventA, eventB].map((id) => ({
      updateOne: { filter: { eventId: id }, update: { $setOnInsert: { eventId: id } }, upsert: true },
    })), { ordered: false });
  });

  it('no escriu res si tots els esdeveniments ja tenen sala', async () => {
    Event.aggregate.mockResolvedValue([]);
    await expect(createMissingEventChats(NOW)).resolves.toEqual({ created: 0 });
    expect(XatEsdeveniment.bulkWrite).not.toHaveBeenCalled();
  });

  it('usa l’hora actual si no se n’indica cap', async () => {
    jest.useFakeTimers({ now: NOW });
    await createMissingEventChats();
    expect(Event.aggregate.mock.calls[0][0][0].$match.endDate.$gte).toEqual(NOW);
  });
});

describe('#252 scheduleDailyEventChats', () => {
  let job;

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => job?.stop());

  it(`crea les sales en arrencar i cada dia a les ${EVENT_CHATS_RUN_UTC.hour}:${EVENT_CHATS_RUN_UTC.minute} UTC`, async () => {
    const run = jest.fn().mockResolvedValue({ created: 3 });
    job = scheduleDailyEventChats({ run, clock: () => new Date() });
    await job.firstRun;
    expect(run).toHaveBeenLastCalledWith(NOW);
    expect(console.log).toHaveBeenCalledWith("Sales de xat d'esdeveniments: 3 creades");

    await jest.advanceTimersByTimeAsync(18 * HOUR + 15 * 60 * 1000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith(new Date('2026-12-02T04:15:00Z'));
  });

  it('per defecte fa servir createMissingEventChats i registra els errors sense detalls', async () => {
    jest.spyOn(Event, 'aggregate')
      .mockRejectedValue(Object.assign(new Error('mongodb://user:pass@host'), { name: 'MongoNetworkError' }));
    job = scheduleDailyEventChats();
    await job.firstRun;
    expect(Event.aggregate).toHaveBeenCalledTimes(1);
    expect(console.error)
      .toHaveBeenCalledWith('Error en crear les sales de xat dels esdeveniments:', 'MongoNetworkError');
    expect(JSON.stringify(console.error.mock.calls)).not.toContain('mongodb://');
  });
});
