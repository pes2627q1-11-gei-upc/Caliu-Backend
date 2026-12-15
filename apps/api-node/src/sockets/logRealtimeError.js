// Real-time server error log (#262, #263). Only the type and the code: messages may
// contain internal data (URIs, credentials, documents), as in errorHandler.js.
export function logRealtimeError(context, err) {
  console.error(`Temps real: ${context}`, JSON.stringify({ name: err?.name ?? 'Error', code: err?.code ?? null }));
}
