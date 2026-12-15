// Client of the WayGo mobility service (#226, HU #211): Bicing/AMBici stations and charging points
// near a point. The key belongs to Caliu and only lives on the server (WAYGO_API_KEY): it never reaches the app.
// If it is not configured or WayGo fails, it returns null and the detail page is shown without the section.

const PATH = '/api/external/nearby-mobility/';
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 30_000;

// Short timeout: the detail page must not wait for WayGo.
function timeoutMs() {
  const value = Number(process.env.WAYGO_TIMEOUT_MS);
  return Number.isInteger(value) && value >= 1 && value <= MAX_TIMEOUT_MS ? value : DEFAULT_TIMEOUT_MS;
}

export function isWayGoConfigured() {
  return Boolean(process.env.WAYGO_API_URL?.trim() && process.env.WAYGO_API_KEY?.trim());
}

// Mobility points (WayGo format) within `radiusMeters` of (lat, lng), or null if there are none.
// Log warnings include neither the key nor the URL.
export async function fetchNearbyMobility({ lat, lng, radiusMeters }) {
  if (!isWayGoConfigured()) return null;

  let url;
  try {
    url = new URL(PATH, process.env.WAYGO_API_URL.trim());
  } catch {
    console.error('WAYGO_API_URL no vàlida: no es mostra la mobilitat');
    return null;
  }
  // WayGo uses "lon" (not "lng") and the radius in meters.
  url.search = new URLSearchParams({ lat: String(lat), lon: String(lng), radius: String(radiusMeters) }).toString();

  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'X-API-Key': process.env.WAYGO_API_KEY.trim() },
      signal: AbortSignal.timeout(timeoutMs()),
    });
    if (!response.ok) {
      console.error(`WayGo ha respost ${response.status}: no es mostra la mobilitat`);
      return null;
    }
    const body = await response.json();
    if (!Array.isArray(body?.results)) {
      console.error('Resposta de WayGo no vàlida: no es mostra la mobilitat');
      return null;
    }
    return body.results;
  } catch (err) {
    console.error(err?.name === 'TimeoutError'
      ? 'WayGo ha tardat massa a respondre: no es mostra la mobilitat'
      : 'No s’ha pogut contactar amb WayGo: no es mostra la mobilitat');
    return null;
  }
}
