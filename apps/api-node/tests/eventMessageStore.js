import { jest } from '@jest/globals';
import mongoose from 'mongoose';
import MissatgeEsdeveniment from '../src/models/MissatgeEsdeveniment.js';
import XatEsdeveniment from '../src/models/XatEsdeveniment.js';

// Persistència simulada dels missatges del xat d'un esdeveniment (#256) per als tests, sense MongoDB.
// No és un test: Jest només executa *.test.js. Cal cridar-la a cada beforeEach (els mocks es restauren).
// `rooms` són les sales existents per eventId; una sala que no hi és es crea amb l'upsert.
export function mockEventMessageStore({ rooms = {} } = {}) {
  const store = { rooms: { ...rooms }, saved: [] };
  const roomOf = (eventId) => (store.rooms[String(eventId)] ? { _id: store.rooms[String(eventId)] } : null);
  jest.spyOn(XatEsdeveniment, 'findOne').mockImplementation(({ eventId }) => ({
    select: () => ({ lean: async () => roomOf(eventId) }),
  }));
  jest.spyOn(XatEsdeveniment, 'findOneAndUpdate').mockImplementation(async ({ eventId }) => {
    store.rooms[String(eventId)] ??= String(new mongoose.Types.ObjectId());
    return roomOf(eventId);
  });
  jest.spyOn(MissatgeEsdeveniment, 'create').mockImplementation(async (doc) => {
    const saved = { _id: new mongoose.Types.ObjectId(), ...doc, createdAt: new Date() };
    store.saved.push(saved);
    return saved;
  });
  return store;
}
