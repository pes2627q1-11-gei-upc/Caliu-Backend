export function notFound(_req, res) {
  res.status(404).json({ error: 'Ruta no trobada' });
}

// Cause summary for the logs, without messages (they may contain URIs, documents or the Python body):
// only the error type and the system code (e.g. "TypeError (ECONNREFUSED)") or the Python status.
function describeCause(cause) {
  if (!cause || typeof cause !== 'object') return null;
  if (Number.isInteger(cause.pythonStatus)) return `Python ${cause.pythonStatus}`;
  const systemCode = [cause.code, cause.cause?.code].find((value) => typeof value === 'string');
  return `${cause.name || 'Error'}${systemCode ? ` (${systemCode})` : ''}`;
}

// Single error format for the whole API: { "error": "message" }, with "code" if the error has one (#143).
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, _req, res, _next) {
  const status = err.status || 500;
  // Only own codes (httpError, marked with isApiError): Mongo errors also have `code`,
  // but numeric and internal, and another library could have a text `errorCode`.
  const code = err.isApiError === true && typeof err.errorCode === 'string' ? err.errorCode : undefined;
  // Persistence errors may include documents, hashes or URIs: in the logs, only status, code and cause.
  if (status >= 500) {
    console.error('Error intern de l’API', JSON.stringify({ status, code: code ?? null, cause: describeCause(err.cause) }));
  }
  const message = err.type === 'entity.parse.failed' ? 'JSON no vàlid'
    : err.type === 'entity.too.large' ? 'Petició massa gran' : err.message;
  // A 5xx with its own code has a message written by us, without internal data: it can be shown.
  const visible = status < 500 || code;
  res.status(status).json({ error: visible ? message : 'Error intern del servidor', ...(code ? { code } : {}) });
}
