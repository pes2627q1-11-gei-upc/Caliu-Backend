import { jest } from '@jest/globals';
import { calendar } from '../src/controllers/calendar.controller.js';
import Interaction from '../src/models/Interaction.js';
import Event from '../src/models/Event.js';

afterEach(() => jest.restoreAllMocks());
it('valida el rang abans de consultar les interaccions i filtra per propietari', async () => {
  const req = { query: { from: '2026-02-30', to: '2026-04-01' }, user: { _id: 'usuari' } };
  const res = { json: jest.fn() };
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
