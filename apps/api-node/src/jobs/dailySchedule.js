// Scheduling of the daily maintenance tasks (#285, #252).
const DAY_MS = 24 * 60 * 60 * 1000;

// Milliseconds until the next daily run at `at` ({hour, minute} UTC); always in the future, never 0.
export function msUntilNextDailyRun(now, at) {
  const next = new Date(now);
  next.setUTCHours(at.hour, at.minute, 0, 0);
  if (next <= now) next.setTime(next.getTime() + DAY_MS);
  return next - now;
}

// A failed run (e.g. MongoDB down) is only logged: it is retried on the next run.
export async function runSafely({ run, clock, describe, errorMessage }) {
  try {
    const line = describe(await run(clock()));
    if (line) console.log(line); // `describe` can silence runs with nothing to report
  } catch (err) {
    // Without the message: driver errors may contain the MongoDB URI.
    console.error(errorMessage, err?.name ?? 'Error');
  }
}

/**
 * Runs `run(now)` now and then every day at `at`. `describe(result)` gives the log line and
 * `errorMessage` prefixes the errors. Returns `stop()` and `firstRun` (the promise of the immediate run).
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
    // The timer must not keep the process alive on its own.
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
 * Runs `run(now)` now and then every `intervalMs` (#271, #401), with the same logging as the daily tasks.
 * Returns `stop()` and `firstRun` (the promise of the immediate run).
 */
export function scheduleIntervalJob(job, intervalMs) {
  const firstRun = runSafely(job);
  const timer = setInterval(() => runSafely(job), intervalMs);
  // The timer must not keep the process alive on its own.
  timer.unref();
  return { firstRun, stop: () => clearInterval(timer) };
}
