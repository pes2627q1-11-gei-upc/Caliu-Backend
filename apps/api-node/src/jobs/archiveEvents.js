import Event from '../models/Event.js';
import { msUntilNextDailyRun, scheduleDailyJob } from './dailySchedule.js';

// Arxivat diari dels esdeveniments acabats (#285).
//
// Arxivar = marcar `archivedAt`, no esborrar: els preferits, l'historial d'assistència i les assistències
// comunes del perfil públic fan referència a l'esdeveniment pel seu _id. Un esdeveniment arxivat ja no surt
// al catàleg (vegeu parseEventQuery), però es pot consultar pel seu id.
//
// S'executa en arrencar api-node i cada dia a les 04:30 UTC, mitja hora després del trigger d'Atlas que
// sincronitza l'agenda (docs/atlas/daily_agenda_sync.js). En arrencar també, perquè el pla gratuït de
// Render adorm el servei i el temporitzador no sempre arriba a l'hora.
export const DAILY_RUN_UTC = Object.freeze({ hour: 4, minute: 30 });

/**
 * Arxiva els esdeveniments amb data de fi anterior a `now` i desarxiva els que el trigger ha allargat
 * (data de fi posterior a `now`). És idempotent. No toca `updatedAt`: arxivar no canvia el contingut.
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

// Mil·lisegons fins a la propera execució diària (sempre en el futur, mai 0).
export function msUntilNextRun(now) {
  return msUntilNextDailyRun(now, DAILY_RUN_UTC);
}

/**
 * Programa l'arxivat: una execució immediata i després cada dia a DAILY_RUN_UTC.
 * Retorna `stop()` i `firstRun` (la promesa de l'execució immediata, útil per als tests).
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
