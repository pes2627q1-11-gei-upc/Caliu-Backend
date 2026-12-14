// Programació de les tasques diàries de manteniment (#285, #252).
const DAY_MS = 24 * 60 * 60 * 1000;

// Mil·lisegons fins a la propera execució diària a `at` ({hour, minute} UTC); sempre en el futur, mai 0.
export function msUntilNextDailyRun(now, at) {
  const next = new Date(now);
  next.setUTCHours(at.hour, at.minute, 0, 0);
  if (next <= now) next.setTime(next.getTime() + DAY_MS);
  return next - now;
}

// Una execució fallida (p. ex. MongoDB caigut) només es registra: es torna a provar a la següent execució.
export async function runSafely({ run, clock, describe, errorMessage }) {
  try {
    const line = describe(await run(clock()));
    if (line) console.log(line); // `describe` pot callar les execucions sense res a dir
  } catch (err) {
    // Sense el missatge: els errors del driver poden contenir la URI de MongoDB.
    console.error(errorMessage, err?.name ?? 'Error');
  }
}

/**
 * Executa `run(now)` ara i després cada dia a `at`. `describe(resultat)` dona la línia de registre i
 * `errorMessage` encapçala els errors. Retorna `stop()` i `firstRun` (la promesa de l'execució immediata).
 */
export function scheduleDailyJob(job) {
  const { at, clock } = job;
  let timer;
  let stopped = false;

  function scheduleNext() {
    if (stopped) return;
    timer = setTimeout(async () => {
      await runSafely(job);
      scheduleNext();
    }, msUntilNextDailyRun(clock(), at));
    // El temporitzador no ha de mantenir viu el procés per si sol.
    timer.unref();
  }

  const firstRun = runSafely(job);
  scheduleNext();
  return {
    firstRun,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/**
 * Executa `run(now)` ara i després cada `intervalMs` (#271, #401), amb el mateix registre que les tasques diàries.
 * Retorna `stop()` i `firstRun` (la promesa de l'execució immediata).
 */
export function scheduleIntervalJob(job, intervalMs) {
  const firstRun = runSafely(job);
  const timer = setInterval(() => runSafely(job), intervalMs);
  // El temporitzador no ha de mantenir viu el procés per si sol.
  timer.unref();
  return { firstRun, stop: () => clearInterval(timer) };
}
