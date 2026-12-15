import Event from '../models/Event.js';
import XatEsdeveniment from '../models/XatEsdeveniment.js';
import { scheduleDailyJob } from './dailySchedule.js';

// Creation of each event's chat room (#252, HU 63).
//
// Events are inserted by the Atlas trigger (docs/atlas/daily_agenda_sync.js) directly into MongoDB,
// without going through api-node: there is no "creation" moment to hook the room to. That is why this task
// creates the room for all non-ended events that do not have one yet. It runs when api-node starts
// (Render's free plan puts the service to sleep) and every day at 04:15 UTC, after the 04:00 trigger.
// Ended events do not need one: they will not have new attendees.
export const EVENT_CHATS_RUN_UTC = Object.freeze({ hour: 4, minute: 15 });

/**
 * Creates the room for events with an end date from `now` onwards that do not have one. It is idempotent:
 * the upsert by `eventId` (unique index) does not duplicate any even if two runs overlap.
 */
export async function createMissingEventChats(now = new Date()) {
  const missing = await Event.aggregate([
    { $match: { endDate: { $gte: now } } },
    {
      $lookup: {
        from: XatEsdeveniment.collection.name, localField: '_id', foreignField: 'eventId', as: 'xat',
      },
    },
    { $match: { xat: { $size: 0 } } },
    { $project: { _id: 1 } },
  ]);
  if (missing.length === 0) return { created: 0 };

  const result = await XatEsdeveniment.bulkWrite(
    missing.map(({ _id }) => ({
      updateOne: { filter: { eventId: _id }, update: { $setOnInsert: { eventId: _id } }, upsert: true },
    })),
    { ordered: false },
  );
  return { created: result.upsertedCount };
}

/**
 * Schedules room creation: an immediate run and then every day at EVENT_CHATS_RUN_UTC.
 * Returns `stop()` and `firstRun` (the promise of the immediate run, useful for tests).
 */
export function scheduleDailyEventChats({ run = createMissingEventChats, clock = () => new Date() } = {}) {
  return scheduleDailyJob({
    at: EVENT_CHATS_RUN_UTC,
    run,
    clock,
    describe: ({ created }) => `Sales de xat d'esdeveniments: ${created} creades`,
    errorMessage: 'Error en crear les sales de xat dels esdeveniments:',
  });
}
