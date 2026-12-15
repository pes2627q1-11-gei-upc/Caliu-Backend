import { findEvents } from './events.controller.js';
import { externalEvent, parseExternalEventQuery } from '../domain/externalEvent.js';

// GET /ext/v1/events (#214, HU #209): agenda by dates and area for external clients (Xematrip).
// Same query as GET /events (sorted by distance when filtering by radius), with the external DTO.
export async function listExternalEvents(req, res, next) {
  try {
    const parsed = parseExternalEventQuery(req.query);
    const { items, total } = await findEvents(parsed);
    res.json({ items: items.map(externalEvent), page: parsed.page, limit: parsed.limit, total });
  } catch (err) {
    next(err);
  }
}
