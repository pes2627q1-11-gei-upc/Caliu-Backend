import mongoose from 'mongoose';

// State of the daily Agenda Cultural sync (`estatSincronitzacio` collection). Only the
// Atlas trigger writes it (docs/atlas/daily_agenda_sync.js); the API only reads it, for the panel summary (#334).
// Open schema (strict: false): the fields are the trigger's (status, day, attempts, lastAttemptAt, nextRetryAt,
// lastError and, since #280, ultimaExecucio).
export const SYNC_STATE_ID = 'daily_agenda_sync';

const syncStateSchema = new mongoose.Schema({ _id: String }, { strict: false, versionKey: false });

export default mongoose.model('SyncState', syncStateSchema, 'estatSincronitzacio');
