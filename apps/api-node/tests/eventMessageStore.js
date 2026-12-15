import { jest } from '@jest/globals';
import mongoose from 'mongoose';
import MissatgeEsdeveniment from '../src/models/MissatgeEsdeveniment.js';
import XatEsdeveniment from '../src/models/XatEsdeveniment.js';

// Mocked persistence of event chat messages (#256, #257, #266) for tests, without MongoDB.
// It is not a test: Jest only runs *.test.js. It must be called in every beforeEach (mocks are restored).
// `rooms` are the existing rooms by eventId; a missing room is created with the upsert.
// Queries only understand the filters used by services/eventMessages.js.
export function mockEventMessageStore({ rooms = {} } = {}) {
  const store = { rooms: { ...rooms }, saved: [] };
  const roomOf = (eventId) => (store.rooms[String(eventId)] ? { _id: store.rooms[String(eventId)] } : null);
  const same = (a, b) => String(a) === String(b);
  // (createdAt, _id) order: ObjectIds all have 24 hexadecimal digits and can be compared as text.
  const compare = (a, b) => a.createdAt - b.createdAt || String(a._id).localeCompare(String(b._id));
  // The `before` filter is { $or: [{ createdAt < c }, { createdAt = c, _id < id }] }: before the cursor (c, id).
  const beforeCursor = (doc, [, { createdAt, _id }]) => compare(doc, { createdAt, _id: _id.$lt }) < 0;
  const matches = (doc, filter) => same(doc.xatId, filter.xatId)
    && (filter._id === undefined || same(doc._id, filter._id))
    && (filter.$or === undefined || beforeCursor(doc, filter.$or));
  const chain = (result) => ({ select: () => chain(result), sort: () => chain(result), limit: (n) => chain(result.slice(0, n)), lean: async () => result });

  // Adds a message directly (to prepare the history), with any desired time.
  store.add = (doc) => {
    const saved = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...doc };
    store.saved.push(saved);
    return saved;
  };
  jest.spyOn(XatEsdeveniment, 'findOne').mockImplementation(({ eventId }) => chain(roomOf(eventId)));
  jest.spyOn(XatEsdeveniment, 'findOneAndUpdate').mockImplementation(async ({ eventId }) => {
    store.rooms[String(eventId)] ??= String(new mongoose.Types.ObjectId());
    return roomOf(eventId);
  });
  jest.spyOn(MissatgeEsdeveniment, 'create').mockImplementation(async (doc) => store.add({ ...doc, createdAt: new Date() }));
  jest.spyOn(MissatgeEsdeveniment, 'findOne').mockImplementation((filter) =>
    chain(store.saved.find((doc) => matches(doc, filter)) ?? null));
  // Soft delete (#266): { _id, deletedAt: null } → $set deletedAt and $unset text.
  jest.spyOn(MissatgeEsdeveniment, 'updateOne').mockImplementation(async (filter, update) => {
    const doc = store.saved.find((row) => same(row._id, filter._id) && (filter.deletedAt !== null || !row.deletedAt));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    Object.assign(doc, update.$set);
    for (const field of Object.keys(update.$unset ?? {})) delete doc[field];
    return { matchedCount: 1, modifiedCount: 1 };
  });
  // From newest to oldest, like `sort({ createdAt: -1, _id: -1 })`.
  jest.spyOn(MissatgeEsdeveniment, 'find').mockImplementation((filter) =>
    chain(store.saved.filter((doc) => matches(doc, filter)).sort((a, b) => compare(b, a))));
  return store;
}
