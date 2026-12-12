import mongoose from 'mongoose';

// Estat de la sincronització diària de l'Agenda Cultural (col·lecció `estatSincronitzacio`). L'escriu només el
// trigger d'Atlas (docs/atlas/daily_agenda_sync.js); l'API només el llegeix, per al resum del panell (#334).
// Esquema obert (strict: false): els camps són els del trigger (status, day, attempts, lastAttemptAt, nextRetryAt,
// lastError i, des de la #280, ultimaExecucio).
export const SYNC_STATE_ID = 'daily_agenda_sync';

const syncStateSchema = new mongoose.Schema({ _id: String }, { strict: false, versionKey: false });

export default mongoose.model('SyncState', syncStateSchema, 'estatSincronitzacio');
