import Event from '../models/Event.js';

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
const DAY_MS = 24 * 60 * 60 * 1000;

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
  const next = new Date(now);
  next.setUTCHours(DAILY_RUN_UTC.hour, DAILY_RUN_UTC.minute, 0, 0);
  if (next <= now) next.setTime(next.getTime() + DAY_MS);
  return next - now;
}

// Una execució fallida (p. ex. MongoDB caigut) només es registra: es torna a provar l'endemà.
async function runSafely(run, clock) {
  try {
    const { archived, restored } = await run(clock());
    console.log(`Arxivat d'esdeveniments: ${archived} arxivats, ${restored} desarxivats`);
  } catch (err) {
    // Sense el missatge: els errors del driver poden contenir la URI de MongoDB.
    console.error('Error en arxivar esdeveniments:', err?.name ?? 'Error');
  }
}

/**
 * Programa l'arxivat: una execució immediata i després cada dia a DAILY_RUN_UTC.
 * Retorna `stop()` i `firstRun` (la promesa de l'execució immediata, útil per als tests).
 */
export function scheduleDailyEventArchive({ run = archiveFinishedEvents, clock = () => new Date() } = {}) {
  let timer;
  let stopped = false;

  function scheduleNext() {
    if (stopped) return;
    timer = setTimeout(async () => {
      await runSafely(run, clock);
      scheduleNext();
    }, msUntilNextRun(clock()));
    // El temporitzador no ha de mantenir viu el procés per si sol.
    timer.unref();
  }

  const firstRun = runSafely(run, clock);
  scheduleNext();
  return {
    firstRun,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
