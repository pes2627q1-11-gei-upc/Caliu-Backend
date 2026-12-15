import mongoose from 'mongoose';
import Event from '../models/Event.js';
import { fetchNearbyMobility } from '../integrations/waygo.js';
import {
  MOBILITY_RADIUS_METERS, UNAVAILABLE_MOBILITY, buildMobility, mobilityOrigin, parseMobilityLimit,
} from '../domain/mobility.js';

// GET /events/{id}/mobility?limit= (#226, #347, HU #211): how to get there sustainably (WayGo data).
// Outside Barcelona, without coordinates, without configuration or if WayGo fails: { available: false }, and the
// detail page is shown without the section. The WayGo key never leaves the server.
export async function getEventMobility(req, res, next) {
  try {
    const { id } = req.params;
    const limit = parseMobilityLimit(req.query.limit);
    const event = mongoose.isValidObjectId(id) ? await Event.findById(id).lean() : null;
    if (!event) return res.status(404).json({ error: 'Esdeveniment no trobat' });

    const origin = mobilityOrigin(event);
    if (!origin) return res.json(UNAVAILABLE_MOBILITY);

    const results = await fetchNearbyMobility({ ...origin, radiusMeters: MOBILITY_RADIUS_METERS });
    return res.json(results ? buildMobility(results, { origin, limit }) : UNAVAILABLE_MOBILITY);
  } catch (err) {
    return next(err);
  }
}
