// Log d'errors del servidor de temps real (#262, #263). Només el tipus i el codi: els missatges poden
// contenir dades internes (URI, credencials, documents), igual que a errorHandler.js.
export function logRealtimeError(context, err) {
  console.error(`Temps real: ${context}`, JSON.stringify({ name: err?.name ?? 'Error', code: err?.code ?? null }));
}
