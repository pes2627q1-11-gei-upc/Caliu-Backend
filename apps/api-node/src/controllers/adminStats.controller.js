import User from '../models/User.js';
import Event from '../models/Event.js';
import SyncState, { SYNC_STATE_ID } from '../models/SyncState.js';
import { lastSyncView } from '../domain/adminStats.js';

// GET /admin/stats (#334, HU #237): dades bàsiques per al resum del panell d'administració. Totes les consultes
// són recomptes o una lectura per id; la ruta ja passa per requireAdmin.
export async function getStats(_req, res, next) {
  try {
    const [users, admins, blocked, catalog, archived, state] = await Promise.all([
      User.countDocuments({}),
      User.countDocuments({ role: 'admin' }),
      User.countDocuments({ block: { $exists: true } }),
      // Catàleg: el que l'app mostra (GET /events), és a dir, els esdeveniments no arxivats (#285).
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
