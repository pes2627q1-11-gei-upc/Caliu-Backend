import { jest } from '@jest/globals';
import mongoose from 'mongoose';
import { calendar } from '../src/controllers/calendar.controller.js';
import Interaction from '../src/models/Interaction.js';
import Event from '../src/models/Event.js';

afterEach(() => jest.restoreAllMocks());
const resStub = () => ({ json: jest.fn(), vary: jest.fn() });
const mockInteractions = (items) => jest.spyOn(Interaction, 'find')
  .mockReturnValue({ select: jest.fn(() => ({ lean: async () => items })) });
it('valida el rang abans de consultar les interaccions i filtra per propietari', async () => {
  const req = { query: { from: '2026-02-30', to: '2026-04-01' }, user: { _id: 'usuari' }, get: () => undefined };
  const res = resStub();
  const next = jest.fn();
  mockInteractions([]);
  await calendar(req, res, next);
  expect(next.mock.calls[0][0].status).toBe(400);
  expect(Interaction.find).not.toHaveBeenCalled();
  req.query.from = '2026-03-01';
  jest.spyOn(Event, 'find').mockReturnValue({ select: () => ({ sort: () => ({ lean: () => [] }) }) });
  await calendar(req, res, next);
  expect(Interaction.find).toHaveBeenCalledWith({ userId: 'usuari', type: { $in: ['favorite', 'going'] } });
  expect(res.json).toHaveBeenCalledWith({ items: [] });
});

// Els actes de dia sencer es desen de 00:00 a 23:59:59 en hora de Barcelona (UTC+1, UTC+2 a l'estiu).
it.each([
  ['hivern', '2026-12-01', '2027-01-01', '2026-11-30T23:00:00.000Z', '2026-12-31T23:00:00.000Z'],
  ['estiu', '2026-07-01', '2026-08-01', '2026-06-30T22:00:00.000Z', '2026-07-31T22:00:00.000Z'],
  ['canvi d’hora', '2026-03-29', '2026-03-30', '2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z'],
])('fa servir els dies en hora de Barcelona (%s)', async (_name, from, to, fromUtc, toUtc) => {
  mockInteractions([]);
  const sort = jest.fn(() => ({ lean: () => [] }));
  const select = jest.fn(() => ({ sort }));
  const find = jest.spyOn(Event, 'find').mockReturnValue({ select });
  await calendar(
    { query: { from, to }, user: { _id: 'usuari' }, get: () => undefined },
    resStub(),
    (e) => { throw e; },
  );
  const filter = find.mock.calls[0][0];
  expect(filter.startDate.$lt.toISOString()).toBe(toUtc);
  expect(filter.$expr.$gte[1].toISOString()).toBe(fromUtc);
  expect(filter.$expr.$gte[0]).toEqual({ $ifNull: ['$endDate', '$startDate'] });
  expect(sort).toHaveBeenCalledWith({ startDate: 1, _id: 1 });
  expect(select).toHaveBeenCalledWith('title startDate endDate images translations sourceLanguage sourceHash');
});

it.each([[['https://example.test/imatge.jpg']], [[]], [undefined], [null]])('conserva les imatges sense exposar metadades internes (%j)', async (images) => {
  mockInteractions([{ eventId: 'event-1', type: 'favorite' }, { eventId: 'event-2', type: 'going' }]);
  const doc = { _id: 'event-1', title: 'Concert', startDate: new Date('2026-12-09'), images,
    translationJob: { leaseToken: 'internal-test-data' }, sourceHash: 'hash-intern' };
  const withoutImage = { _id: 'event-2', title: 'Mostra', startDate: doc.startDate };
  const select = jest.fn(() => ({ sort: () => ({ lean: () => [doc, withoutImage] }) }));
  jest.spyOn(Event, 'find').mockReturnValue({ select });
  const res = resStub();
  await calendar({ query: { from: '2026-12-01', to: '2027-01-01' }, user: { _id: 'usuari' }, get: () => undefined }, res,
    (e) => { throw e; });
  expect(res.json).toHaveBeenCalledWith({ items: [{ _id: doc._id, title: doc.title, startDate: doc.startDate,
    endDate: undefined, images: images ?? [], sources: ['favorite'] },
  { ...withoutImage, endDate: undefined, images: [], sources: ['going'] }] });
  expect(Interaction.find).toHaveBeenCalledTimes(1);
  expect(Event.find).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenCalledWith('title startDate endDate images translations sourceLanguage sourceHash');
});

it.each([
  [['favorite'], ['favorite']],
  [['going'], ['going']],
  [['favorite', 'going'], ['favorite', 'going']],
  [['going', 'favorite'], ['favorite', 'going']],
  [['favorite', 'favorite'], ['favorite']],
])('retorna les fonts reals sense duplicats (%j)', async (types, sources) => {
  const id = new mongoose.Types.ObjectId();
  const findInteractions = mockInteractions(types.map((type) => ({ eventId: new mongoose.Types.ObjectId(String(id)), type })));
  const doc = { _id: id, title: 'Concert', startDate: new Date('2026-12-09') };
  const find = jest.spyOn(Event, 'find').mockReturnValue({
    select: () => ({ sort: () => ({ lean: async () => [doc] }) }),
  });
  const res = resStub();
  await calendar({ query: { from: '2026-12-01', to: '2027-01-01' }, user: { _id: 'usuari' }, get: () => undefined }, res,
    (e) => { throw e; });
  expect(res.json).toHaveBeenCalledWith({ items: [{ ...doc, endDate: undefined, images: [], sources }] });
  expect(findInteractions).toHaveBeenCalledTimes(1);
  expect(findInteractions.mock.results[0].value.select).toHaveBeenCalledWith('eventId type');
  expect(find).toHaveBeenCalledTimes(1);
  expect(find.mock.calls[0][0]._id).toEqual({ $in: [String(id)] });
});
