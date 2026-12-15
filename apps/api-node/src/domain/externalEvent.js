import { parseEventQuery, QueryError } from './eventQuery.js';

const EXTERNAL_PARAMS = ['from', 'to', 'comarca', 'lat', 'lng', 'radiusKm', 'page', 'limit'];

// GET /ext/v1/events parameters (#214), according to the contract with Xematrip: a date range
// and ONE area (a single comarca, or a radius around a point), with pagination. Any
// other parameter is rejected. Date, number and pagination validation is that of parseEventQuery.
// Outside the development environment test data is hidden, as the chat does (rag.py).
export function parseExternalEventQuery(query = {}, now = new Date(), appEnv = process.env.APP_ENV) {
  const unknown = Object.keys(query).filter((key) => !EXTERNAL_PARAMS.includes(key));
  if (unknown.length) throw new QueryError(`Paràmetre no admès: ${unknown.join(', ')}`);

  const byRadius = ['lat', 'lng', 'radiusKm'].some((key) => query[key] !== undefined);
  const byComarca = query.comarca !== undefined;
  if (byRadius === byComarca) {
    throw new QueryError('Cal indicar una sola zona: "comarca", o bé "lat", "lng" i "radiusKm"');
  }
  if (byRadius && ['lat', 'lng', 'radiusKm'].some((key) => query[key] === undefined)) {
    throw new QueryError('La zona per radi requereix "lat", "lng" i "radiusKm"');
  }
  if (byComarca) {
    // An empty one or several (Gironès,Selva or ?comarca=a&comarca=b) do not meet the contract.
    const comarques = Array.isArray(query.comarca) ? query.comarca : String(query.comarca).split(',');
    if (comarques.map((value) => String(value).trim()).filter(Boolean).length !== 1) {
      throw new QueryError('Paràmetre "comarca" invàlid (ha de ser una sola comarca, no buida)');
    }
  }

  const parsed = parseEventQuery(query, now);
  if (String(appEnv ?? '').trim().toLowerCase() !== 'development') {
    parsed.filter.source = { $ne: 'seed' };
  }
  return parsed;
}

// Event DTO for external clients (#213), according to the contract with Xematrip:
// only title, dates, schedule, location (address, municipality, comarca and coordinates), tags
// and official link. Explicit list: description, categories, price, images,
// contact and any internal field are left out.
//
// It is pure logic (does not touch the database): it lives in domain/ and not in models/Event.js because
// several tests replace that whole module with a mocked model.
export function externalEvent(event) {
  return {
    title: event.title,
    startDate: event.startDate,
    endDate: event.endDate ?? null,
    schedule: event.schedule ?? '',
    location: {
      address: event.address ?? '',
      municipality: event.municipality ?? '',
      comarca: event.comarca ?? '',
      coordinates: event.location?.coordinates ? [...event.location.coordinates] : null, // [lng, lat]
    },
    tags: [...(event.tags ?? [])],
    url: event.url ?? '',
  };
}
