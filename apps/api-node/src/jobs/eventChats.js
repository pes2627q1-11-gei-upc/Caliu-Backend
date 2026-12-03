import Event from '../models/Event.js';
import XatEsdeveniment from '../models/XatEsdeveniment.js';
import { scheduleDailyJob } from './dailySchedule.js';

// Creació de la sala de xat de cada esdeveniment (#252, HU 63).
//
// Els esdeveniments els insereix el trigger d'Atlas (docs/atlas/daily_agenda_sync.js) directament a MongoDB,
// sense passar per api-node: no hi ha cap moment de "creació" on enganxar-hi la sala. Per això aquesta tasca
// crea la sala de tots els esdeveniments no acabats que encara no en tenen. S'executa en arrencar api-node
// (el pla gratuït de Render adorm el servei) i cada dia a les 04:15 UTC, després del trigger de les 04:00.
// Els esdeveniments acabats no en necessiten: ja no tindran nous assistents.
export const EVENT_CHATS_RUN_UTC = Object.freeze({ hour: 4, minute: 15 });

/**
 * Crea la sala dels esdeveniments amb data de fi a partir de `now` que no en tenen. És idempotent:
 * l'upsert per `eventId` (índex únic) no en duplica cap encara que dues execucions coincideixin.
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
 * Programa la creació de sales: una execució immediata i després cada dia a EVENT_CHATS_RUN_UTC.
 * Retorna `stop()` i `firstRun` (la promesa de l'execució immediata, útil per als tests).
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
