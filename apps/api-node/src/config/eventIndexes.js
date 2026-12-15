import Event from '../models/Event.js';

// Catalog no-duplicates guarantee (#284, HU #26).
//
// The Atlas trigger (docs/atlas/daily_agenda_sync.js) saves each event with an upsert by `code`, the agenda's
// official code. The upsert avoids duplicates within one run, but if two runs overlap (e.g. a manual
// one with `force` while the scheduled one is running), only the unique index on `code` prevents two documents
// with the same code from being created. That is why Mongoose autoIndex is not trusted here, since it builds indexes in
// the background and only warns if they fail: we check there are no duplicates and create the index before opening the
// port.

// Read-only audit: groups of documents that share a `code`. The codes are public (open data).
export async function auditEventCodes() {
  const duplicateGroups = await Event.aggregate([
    { $group: { _id: '$code', count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $sort: { count: -1, _id: 1 } },
    { $project: { _id: 0, code: '$_id', count: 1 } },
  ]).allowDiskUse(true);
  return { duplicateGroups };
}

export async function initializeEventIndexes() {
  const report = await auditEventCodes();
  if (report.duplicateGroups.length) {
    const codes = report.duplicateGroups.slice(0, 10).map(({ code, count }) => `${code} (${count})`).join(', ');
    console.error(`Esdeveniments amb el codi repetit: ${report.duplicateGroups.length} codis. Primers: ${codes}`);
    const error = new Error('Hi ha esdeveniments amb el codi repetit: cal eliminar-ne els duplicats abans de crear l’índex únic');
    error.name = 'EventDuplicatesFound';
    throw error;
  }
  // createIndexes neither removes nor modifies existing indexes (never syncIndexes).
  await Event.createIndexes();
  return report;
}
