// Mobilitat sostenible a prop d'un esdeveniment (#226, HU #211, #347): lògica pura sobre les dades de WayGo.
// Abast acordat amb WayGo: només Barcelona. El resum de la fitxa el calcula Caliu (WayGo no el dona).

import { QueryError } from './eventQuery.js';

// Radi que es demana a WayGo (el seu per defecte) i distància del resum («a menys de 500 m»).
export const MOBILITY_RADIUS_METERS = 1500;
export const SUMMARY_WITHIN_METERS = 500;

// Punts que es retornen per defecte i com a màxim (paràmetre "limit"). El resum compta tots els punts.
export const MOBILITY_DEFAULT_LIMIT = 10;
export const MOBILITY_MAX_LIMIT = 30;

export const UNAVAILABLE_MOBILITY = Object.freeze({ available: false, origin: null, summary: null, total: 0, points: [] });

const fold = (value) => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const text = (value) => (typeof value === 'string' ? value : '');
// Només enllaços https: res de "javascript:" ni altres esquemes dins d'un botó de l'app.
const httpsUrl = (value) => (typeof value === 'string' && value.startsWith('https://') ? value : '');

// Paràmetre "limit" de GET /events/{id}/mobility: enter entre 1 i MOBILITY_MAX_LIMIT.
export function parseMobilityLimit(value) {
  if (value === undefined) return MOBILITY_DEFAULT_LIMIT;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > MOBILITY_MAX_LIMIT) {
    throw new QueryError(`Paràmetre "limit" invàlid (enter entre 1 i ${MOBILITY_MAX_LIMIT})`);
  }
  return limit;
}

const isLatLng = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng)
  && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

// Coordenades d'un punt de WayGo per al mini-mapa. WayGo no les envia a part: les deduïm de
// "destination=lat,lon" del maps_url. Si algun dia envia "lat"/"lon", tenen prioritat. Sense coordenades: null.
export function pointCoordinates(point) {
  if (isLatLng(point?.lat, point?.lon)) return { lat: point.lat, lng: point.lon };
  if (typeof point?.maps_url !== 'string') return null;
  let destination;
  try {
    destination = new URL(point.maps_url).searchParams.get('destination');
  } catch {
    return null;
  }
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(destination ?? '');
  if (!match) return null;
  const [lat, lng] = [Number(match[1]), Number(match[2])];
  return isLatLng(lat, lng) ? { lat, lng } : null;
}

// Punt on buscar la mobilitat, o null si l'esdeveniment no és de Barcelona o no té coordenades.
export function mobilityOrigin(event) {
  const [lng, lat] = event?.location?.coordinates ?? [];
  if (fold(event?.municipality) !== 'barcelona' || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return { lat, lng };
}

// DTO: un punt de WayGo amb els noms de camp de l'API de Caliu. Els tipus desconeguts es descarten.
export function toMobilityPoint(point) {
  const coordinates = pointCoordinates(point);
  const base = {
    id: text(point?.point_id),
    type: point?.type,
    name: text(point?.name),
    address: text(point?.address),
    distanceMeters: Math.round(number(point?.distance_meters)),
    mapsUrl: httpsUrl(point?.maps_url),
    lat: coordinates?.lat ?? null,
    lng: coordinates?.lng ?? null,
  };
  if (point?.type === 'bike_station') {
    return {
      ...base,
      system: text(point.system),
      electricBikes: number(point.available_electric_bikes),
      mechanicalBikes: number(point.available_mechanical_bikes),
      freeSlots: number(point.available_slots),
    };
  }
  if (point?.type === 'charging_point') {
    return {
      ...base,
      chargers: number(point.number_of_chargers),
      availableChargers: number(point.available_chargers),
      status: text(point.status),
      speed: text(point.speed_category),
      current: text(point.current_type),
    };
  }
  return null;
}

// Resum per a la fitxa: «N estacions de bici a menys de 500 m · M ancoratges lliures · K carregadors».
export function summarizeMobility(points, withinMeters = SUMMARY_WITHIN_METERS) {
  const near = points.filter((point) => point.distanceMeters <= withinMeters);
  const bikes = near.filter((point) => point.type === 'bike_station');
  return {
    bikeStations: bikes.length,
    freeSlots: bikes.reduce((sum, point) => sum + point.freeSlots, 0),
    chargingPoints: near.filter((point) => point.type === 'charging_point').length,
    withinMeters,
  };
}

// Resposta de GET /events/{id}/mobility a partir dels resultats de WayGo. Sense punts vàlids, no es mostra.
// "origin" és l'esdeveniment (centre del mini-mapa); "total" i el resum compten tots els punts, i "points"
// només els `limit` més propers.
export function buildMobility(results, { origin = null, limit = MOBILITY_DEFAULT_LIMIT } = {}) {
  const points = results.map(toMobilityPoint).filter(Boolean)
    .sort((a, b) => a.distanceMeters - b.distanceMeters);
  if (!points.length) return { ...UNAVAILABLE_MOBILITY, points: [] };
  return {
    available: true,
    origin,
    summary: summarizeMobility(points),
    total: points.length,
    points: points.slice(0, limit),
  };
}
