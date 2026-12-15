// Admin panel summary (#334, HU #237). Pure logic, no database.

// ISO date or null. Validated before serializing: toISOString() throws with an invalid date (an old or
// hand-written state), and the whole summary, counts included, would end in a 500.
function iso(value) {
  if (!(value instanceof Date) && typeof value !== 'string' && typeof value !== 'number') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
const count = (value) => (Number.isFinite(value) ? value : null);

// Summary figures of the last run (#280, `ultimaExecucio`). Only counters and times: the error details
// can be checked in Atlas. null if the trigger does not save the summary yet.
function runSummary(summary) {
  if (!summary || typeof summary !== 'object') return null;
  return {
    start: iso(summary.inici),
    end: iso(summary.fi),
    durationMs: count(summary.durada_ms),
    requests: count(summary.peticions),
    retries: count(summary.reintents),
    read: count(summary.llegits),
    inserted: count(summary.inserits),
    updated: count(summary.actualitzats),
    errors: count(summary.errors),
  };
}

// Date and result of the last sync. null if the trigger has never run.
// `status`: success, retry_scheduled (it will be retried at `nextRetryAt`), failed or gave_up.
export function lastSyncView(state) {
  if (!state) return null;
  return {
    status: typeof state.status === 'string' ? state.status : null,
    at: iso(state.lastAttemptAt),
    day: typeof state.day === 'string' ? state.day : null,
    attempts: count(state.attempts),
    nextRetryAt: iso(state.nextRetryAt),
    error: typeof state.lastError === 'string' ? state.lastError : null,
    summary: runSummary(state.ultimaExecucio),
  };
}
