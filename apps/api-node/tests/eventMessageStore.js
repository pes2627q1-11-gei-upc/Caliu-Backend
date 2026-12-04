import { jest } from '@jest/globals';
import mongoose from 'mongoose';
import MissatgeEsdeveniment from '../src/models/MissatgeEsdeveniment.js';
import XatEsdeveniment from '../src/models/XatEsdeveniment.js';

// Persistència simulada dels missatges del xat d'un esdeveniment (#256, #257, #266) per als tests, sense MongoDB.
// No és un test: Jest només executa *.test.js. Cal cridar-la a cada beforeEach (els mocks es restauren).
// `rooms` són les sales existents per eventId; una sala que no hi és es crea amb l'upsert.
// Les consultes només entenen els filtres que fa servir services/eventMessages.js.
export function mockEventMessageStore({ rooms = {} } = {}) {
  const store = { rooms: { ...rooms }, saved: [] };
  const roomOf = (eventId) => (store.rooms[String(eventId)] ? { _id: store.rooms[String(eventId)] } : null);
  const same = (a, b) => String(a) === String(b);
  // Ordre de (createdAt, _id): els ObjectId tenen tots 24 xifres hexadecimals i es poden comparar com a text.
  const compare = (a, b) => a.createdAt - b.createdAt || String(a._id).localeCompare(String(b._id));
  // El filtre de `before` és { $or: [{ createdAt < c }, { createdAt = c, _id < id }] }: anterior al cursor (c, id).
  const beforeCursor = (doc, [, { createdAt, _id }]) => compare(doc, { createdAt, _id: _id.$lt }) < 0;
  const matches = (doc, filter) => same(doc.xatId, filter.xatId)
    && (filter._id === undefined || same(doc._id, filter._id))
    && (filter.$or === undefined || beforeCursor(doc, filter.$or));
  const chain = (result) => ({ select: () => chain(result), sort: () => chain(result), limit: (n) => chain(result.slice(0, n)), lean: async () => result });

  // Afegeix un missatge directament (per preparar l'historial), amb l'hora que es vulgui.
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
  // Esborrat lògic (#266): { _id, deletedAt: null } → $set deletedAt i $unset text.
  jest.spyOn(MissatgeEsdeveniment, 'updateOne').mockImplementation(async (filter, update) => {
    const doc = store.saved.find((row) => same(row._id, filter._id) && (filter.deletedAt !== null || !row.deletedAt));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    Object.assign(doc, update.$set);
    for (const field of Object.keys(update.$unset ?? {})) delete doc[field];
    return { matchedCount: 1, modifiedCount: 1 };
  });
  // Del més nou al més antic, com `sort({ createdAt: -1, _id: -1 })`.
  jest.spyOn(MissatgeEsdeveniment, 'find').mockImplementation((filter) =>
    chain(store.saved.filter((doc) => matches(doc, filter)).sort((a, b) => compare(b, a))));
  return store;
}
