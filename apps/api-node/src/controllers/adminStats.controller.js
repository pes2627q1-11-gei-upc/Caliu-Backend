import User from '../models/User.js';
import Event from '../models/Event.js';
import SyncState, { SYNC_STATE_ID } from '../models/SyncState.js';
import { lastSyncView } from '../domain/adminStats.js';

// GET /admin/stats (#334, HU #237): basic data for the admin panel summary. All queries
// are counts or a read by id; the route already goes through requireAdmin.
export async function getStats(_req, res, next) {
  try {
    const [users, admins, blocked, catalog, archived, state] = await Promise.all([
      User.countDocuments({}),
      User.countDocuments({ role: 'admin' }),
      User.countDocuments({ block: { $exists: true } }),
      // Catalog: what the app shows (GET /events), that is, non-archived events (#285).
      Event.countDocuments({ archivedAt: null }),
      Event.countDocuments({ archivedAt: { $ne: null } }),
      SyncState.findById(SYNC_STATE_ID).lean(),
    ]);
    res.json({
      users: { total: users, admins, blocked },
      events: { catalog, archived },
      lastSync: lastSyncView(state),
      generatedAt: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
}
