import EventReminder from '../models/EventReminder.js';

// Índex dels recordatoris enviats (#404). Abans n'hi havia un per persona i acte, amb l'índex únic (userId, eventId);
// ara n'hi ha un de cada tipus. Els registres antics són del mateix dia (`same_day`), i l'índex antic, que impediria
// el del dia abans, s'esborra. És idempotent: es pot executar a cada arrencada.
const OLD_INDEX = 'userId_1_eventId_1';
// La col·lecció o l'índex ja no hi són (base de dades nova o ja migrada).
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
