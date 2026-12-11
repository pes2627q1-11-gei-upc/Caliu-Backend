// Resum del panell d'administració (#334, HU #237). Lògica pura, sense base de dades.

const iso = (value) => (value ? new Date(value).toISOString() : null);
const count = (value) => (Number.isFinite(value) ? value : null);

// Xifres del resum de l'última execució (#280, `ultimaExecucio`). Només comptadors i temps: el detall dels errors
// es pot consultar a Atlas. null si el trigger encara no desa el resum.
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

// Data i resultat de l'última sincronització. null si el trigger no s'ha executat mai.
// `status`: success, retry_scheduled (es tornarà a provar a `nextRetryAt`), failed o gave_up.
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
