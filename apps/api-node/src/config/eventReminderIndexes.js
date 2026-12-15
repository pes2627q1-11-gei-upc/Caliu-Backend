import EventReminder from '../models/EventReminder.js';

// Index of sent reminders (#404). Before, there was one per person and event, with the unique index (userId, eventId);
// now there is one of each type. Old records are same-day ones (`same_day`), and the old index, which would prevent
// the day-before one, is dropped. It is idempotent: it can run on every startup.
const OLD_INDEX = 'userId_1_eventId_1';
// The collection or the index no longer exists (new or already migrated database).
const ALREADY_GONE = new Set(['IndexNotFound', 'NamespaceNotFound']);

export async function initializeEventReminderIndexes() {
  await EventReminder.updateMany({ kind: { $exists: false } }, { $set: { kind: 'same_day' } });
  try {
    await EventReminder.collection.dropIndex(OLD_INDEX);
  } catch (err) {
    if (!ALREADY_GONE.has(err?.codeName)) throw err;
  }
  await EventReminder.createIndexes();
}
