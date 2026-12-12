import { jest } from '@jest/globals';
import { calendar } from '../src/controllers/calendar.controller.js';
import Interaction from '../src/models/Interaction.js';
import Event from '../src/models/Event.js';

afterEach(() => jest.restoreAllMocks());
const resStub = () => ({ json: jest.fn(), vary: jest.fn() });
it('valida el rang abans de consultar les interaccions i filtra per propietari', async () => {
  const req = { query: { from: '2026-02-30', to: '2026-04-01' }, user: { _id: 'usuari' }, get: () => undefined };
  const res = resStub();
  const next = jest.fn();
  jest.spyOn(Interaction, 'distinct').mockResolvedValue([]);
  await calendar(req, res, next);
  expect(next.mock.calls[0][0].status).toBe(400);
  expect(Interaction.distinct).not.toHaveBeenCalled();
  req.query.from = '2026-03-01';
  jest.spyOn(Event, 'find').mockReturnValue({ select: () => ({ sort: () => ({ lean: () => [] }) }) });
  await calendar(req, res, next);
  expect(Interaction.distinct.mock.calls[0][1].userId).toBe('usuari');
  expect(res.json).toHaveBeenCalledWith({ items: [] });
});

// Els actes de dia sencer es desen de 00:00 a 23:59:59 en hora de Barcelona (UTC+1, UTC+2 a l'estiu).
it.each([
  ['hivern', '2026-12-01', '2027-01-01', '2026-11-30T23:00:00.000Z', '2026-12-31T23:00:00.000Z'],
  ['estiu', '2026-07-01', '2026-08-01', '2026-06-30T22:00:00.000Z', '2026-07-31T22:00:00.000Z'],
  ['canvi d’hora', '2026-03-29', '2026-03-30', '2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z'],
])('fa servir els dies en hora de Barcelona (%s)', async (_name, from, to, fromUtc, toUtc) => {
  jest.spyOn(Interaction, 'distinct').mockResolvedValue([]);
  const select = jest.fn(() => ({ sort: () => ({ lean: () => [] }) }));
  const find = jest.spyOn(Event, 'find').mockReturnValue({ select });
  await calendar(
    { query: { from, to }, user: { _id: 'usuari' }, get: () => undefined },
    resStub(),
    (e) => { throw e; },
  );
  const filter = find.mock.calls[0][0];
  expect(filter.startDate.$lt.toISOString()).toBe(toUtc);
  expect(filter.$expr.$gte[1].toISOString()).toBe(fromUtc);
  expect(select).toHaveBeenCalledWith('title startDate endDate images translations sourceLanguage sourceHash');
});

it.each([[['https://example.test/imatge.jpg']], [[]], [undefined], [null]])('conserva les imatges sense exposar metadades internes (%j)', async (images) => {
  jest.spyOn(Interaction, 'distinct').mockResolvedValue(['event-1']);
  const doc = { _id: 'event-1', title: 'Concert', startDate: new Date('2026-12-09'), images,
    translationJob: { leaseToken: 'internal-test-data' }, sourceHash: 'hash-intern' };
  const withoutImage = { _id: 'event-2', title: 'Mostra', startDate: doc.startDate };
  const select = jest.fn(() => ({ sort: () => ({ lean: () => [doc, withoutImage] }) }));
  jest.spyOn(Event, 'find').mockReturnValue({ select });
  const res = resStub();
  await calendar({ query: { from: '2026-12-01', to: '2027-01-01' }, user: { _id: 'usuari' }, get: () => undefined }, res,
    (e) => { throw e; });
  expect(res.json).toHaveBeenCalledWith({ items: [{ _id: doc._id, title: doc.title, startDate: doc.startDate,
    endDate: undefined, images: images ?? [] }, { ...withoutImage, endDate: undefined, images: [] }] });
  expect(Interaction.distinct).toHaveBeenCalledTimes(1);
  expect(Event.find).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenCalledWith('title startDate endDate images translations sourceLanguage sourceHash');
});
