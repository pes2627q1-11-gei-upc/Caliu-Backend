import { jest } from '@jest/globals';
import Event from '../src/models/Event.js';
import { parseEventQuery } from '../src/domain/eventQuery.js';
import {
  archiveFinishedEvents, DAILY_RUN_UTC, msUntilNextRun, scheduleDailyEventArchive,
} from '../src/jobs/archiveEvents.js';

// #285: tasca diària que arxiva els esdeveniments acabats. Models simulats, cap MongoDB.
const NOW = new Date('2026-12-01T10:00:00Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('#285 archiveFinishedEvents', () => {
  beforeEach(() => {
    jest.spyOn(Event, 'updateMany')
      .mockResolvedValueOnce({ modifiedCount: 3 })
      .mockResolvedValueOnce({ modifiedCount: 1 });
  });

  it('arxiva els acabats i desarxiva els que s’han allargat, sense tocar updatedAt', async () => {
    await expect(archiveFinishedEvents(NOW)).resolves.toEqual({ archived: 3, restored: 1 });
    expect(Event.updateMany).toHaveBeenNthCalledWith(1,
      { archivedAt: null, endDate: { $lt: NOW } }, { $set: { archivedAt: NOW } }, { timestamps: false });
    expect(Event.updateMany).toHaveBeenNthCalledWith(2,
      { archivedAt: { $ne: null }, endDate: { $gte: NOW } }, { $unset: { archivedAt: 1 } }, { timestamps: false });
  });

  it('usa l’hora actual si no se n’indica cap', async () => {
    jest.useFakeTimers({ now: NOW });
    await archiveFinishedEvents();
    expect(Event.updateMany.mock.calls[0][0].endDate.$lt).toEqual(NOW);
  });
});

describe('#285 msUntilNextRun', () => {
  const at = (iso) => msUntilNextRun(new Date(iso));

  it(`programa la propera execució a les ${DAILY_RUN_UTC.hour}:${DAILY_RUN_UTC.minute} UTC`, () => {
    expect(at('2026-12-01T00:00:00Z')).toBe(4 * HOUR + 30 * MINUTE);
    expect(at('2026-12-01T04:29:00Z')).toBe(MINUTE);
  });

  it('passa a l’endemà si ja és l’hora o més tard', () => {
    expect(at('2026-12-01T04:30:00Z')).toBe(24 * HOUR);
    expect(at('2026-12-01T10:00:00Z')).toBe(18 * HOUR + 30 * MINUTE);
    expect(at('2026-12-31T23:00:00Z')).toBe(5 * HOUR + 30 * MINUTE); // canvi d'any
  });
});

describe('#285 scheduleDailyEventArchive', () => {
  let run;
  let job;

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    run = jest.fn().mockResolvedValue({ archived: 2, restored: 0 });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => job?.stop());

  it('s’executa en arrencar i després cada dia a l’hora fixada', async () => {
    job = scheduleDailyEventArchive({ run, clock: () => new Date() });
    await job.firstRun;
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenLastCalledWith(NOW);
    expect(console.log).toHaveBeenCalledWith("Arxivat d'esdeveniments: 2 arxivats, 0 desarxivats");

    await jest.advanceTimersByTimeAsync(18 * HOUR + 30 * MINUTE - 1);
    expect(run).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith(new Date('2026-12-02T04:30:00Z'));

    await jest.advanceTimersByTimeAsync(24 * HOUR);
    expect(run).toHaveBeenCalledTimes(3);
    expect(run).toHaveBeenLastCalledWith(new Date('2026-12-03T04:30:00Z'));
  });

  it('un error només es registra, sense detalls, i la tasca continua l’endemà', async () => {
    run.mockRejectedValueOnce(Object.assign(new Error('mongodb://user:pass@host'), { name: 'MongoNetworkError' }));
    job = scheduleDailyEventArchive({ run, clock: () => new Date() });
    await job.firstRun;
    expect(console.error).toHaveBeenCalledWith('Error en arxivar esdeveniments:', 'MongoNetworkError');
    expect(JSON.stringify(console.error.mock.calls)).not.toContain('mongodb://');

    await jest.advanceTimersByTimeAsync(18 * HOUR + 30 * MINUTE);
    expect(run).toHaveBeenCalledTimes(2);
    expect(console.log).toHaveBeenCalledTimes(1);
  });

  it('registra un error sense nom', async () => {
    run.mockRejectedValueOnce(null);
    job = scheduleDailyEventArchive({ run, clock: () => new Date() });
    await job.firstRun;
    expect(console.error).toHaveBeenCalledWith('Error en arxivar esdeveniments:', 'Error');
  });

  it('stop() atura les execucions programades', async () => {
    job = scheduleDailyEventArchive({ run, clock: () => new Date() });
    await job.firstRun;
    job.stop();
    await jest.advanceTimersByTimeAsync(3 * 24 * HOUR);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('stop() durant una execució programada no en programa cap altra', async () => {
    let finish;
    job = scheduleDailyEventArchive({ run, clock: () => new Date() });
    await job.firstRun;
    run.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await jest.advanceTimersByTimeAsync(18 * HOUR + 30 * MINUTE);
    job.stop();
    finish({ archived: 0, restored: 0 });
    await jest.advanceTimersByTimeAsync(3 * 24 * HOUR);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('per defecte fa servir archiveFinishedEvents i l’hora real', async () => {
    jest.spyOn(Event, 'updateMany').mockResolvedValue({ modifiedCount: 0 });
    job = scheduleDailyEventArchive();
    await job.firstRun;
    expect(Event.updateMany).toHaveBeenCalledWith(
      { archivedAt: null, endDate: { $lt: NOW } }, { $set: { archivedAt: NOW } }, { timestamps: false });
  });
});

describe('#285 catàleg sense esdeveniments arxivats', () => {
  it('parseEventQuery exclou els arxivats, també amb un "from" passat', () => {
    expect(parseEventQuery({}, NOW).filter).toMatchObject({ archivedAt: null });
    expect(parseEventQuery({ from: '2020-01-01T00:00:00Z' }, NOW).filter)
      .toMatchObject({ archivedAt: null, endDate: { $gte: new Date('2020-01-01T00:00:00Z') } });
  });
});
