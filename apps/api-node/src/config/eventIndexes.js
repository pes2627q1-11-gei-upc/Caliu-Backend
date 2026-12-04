import Event from '../models/Event.js';

// Garantia de no duplicats del catàleg (#284, HU #26).
//
// El trigger d'Atlas (docs/atlas/daily_agenda_sync.js) desa cada esdeveniment amb un upsert per `code`, el codi
// oficial de l'agenda. L'upsert evita els duplicats d'una execució, però si dues execucions coincideixen (p. ex. una
// manual amb `force` mentre corre la programada), només l'índex únic de `code` impedeix que es creïn dos documents
// amb el mateix codi. Per això aquí no es confia en l'autoIndex de Mongoose, que crea els índexs en segon pla i
// només avisa si fallen: es comprova que no hi hagi duplicats i es crea l'índex abans d'obrir el port.

// Auditoria de només lectura: grups de documents que comparteixen `code`. Els codis són públics (dades obertes).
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
  // createIndexes no elimina ni modifica índexs existents (mai syncIndexes).
  await Event.createIndexes();
  return report;
}
