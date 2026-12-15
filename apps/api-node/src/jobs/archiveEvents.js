import Event from '../models/Event.js';
import { msUntilNextDailyRun, scheduleDailyJob } from './dailySchedule.js';

// Daily archiving of ended events (#285).
//
// Archiving = setting `archivedAt`, not deleting: favorites, attendance history and common
// attendances of the public profile refer to the event by its _id. An archived event no longer appears
// in the catalog (see parseEventQuery), but it can be queried by its id.
//
// It runs when api-node starts and every day at 04:30 UTC, half an hour after the Atlas trigger that
// syncs the agenda (docs/atlas/daily_agenda_sync.js). Also on startup, because Render's free
// plan puts the service to sleep and the timer does not always fire on time.
export const DAILY_RUN_UTC = Object.freeze({ hour: 4, minute: 30 });

/**
 * Archives events with an end date before `now` and unarchives those the trigger has extended
 * (end date after `now`). It is idempotent. Does not touch `updatedAt`: archiving does not change the content.
 */
export async function archiveFinishedEvents(now = new Date()) {
  const [archived, restored] = await Promise.all([
    Event.updateMany(
      { archivedAt: null, endDate: { $lt: now } },
      { $set: { archivedAt: now } },
      { timestamps: false },
    ),
    Event.updateMany(
      { archivedAt: { $ne: null }, endDate: { $gte: now } },
      { $unset: { archivedAt: 1 } },
      { timestamps: false },
    ),
  ]);
  return { archived: archived.modifiedCount, restored: restored.modifiedCount };
}

// Milliseconds until the next daily run (always in the future, never 0).
export function msUntilNextRun(now) {
  return msUntilNextDailyRun(now, DAILY_RUN_UTC);
}

/**
 * Schedules archiving: an immediate run and then every day at DAILY_RUN_UTC.
 * Returns `stop()` and `firstRun` (the promise of the immediate run, useful for tests).
 */
export function scheduleDailyEventArchive({ run = archiveFinishedEvents, clock = () => new Date() } = {}) {
  return scheduleDailyJob({
    at: DAILY_RUN_UTC,
    run,
    clock,
    describe: ({ archived, restored }) => `Arxivat d'esdeveniments: ${archived} arxivats, ${restored} desarxivats`,
    errorMessage: 'Error en arxivar esdeveniments:',
  });
}
