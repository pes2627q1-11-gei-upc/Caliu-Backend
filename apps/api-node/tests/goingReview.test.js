import { jest } from '@jest/globals';
import { going } from '../src/controllers/going.controller.js';
import Event from '../src/models/Event.js';
import Interaction from '../src/models/Interaction.js';

afterEach(() => jest.restoreAllMocks());
it('impedeix afegir un acte acabat o arxivat i permet desmarcar-lo', async () => {
  const req = { params: { id: '64b7f0c2a1b2c3d4e5f60718' }, user: { _id: 'persona' }, method: 'PUT' };
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), sendStatus: jest.fn() };
  jest.spyOn(Event, 'exists').mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValue(true);
  jest.spyOn(Interaction, 'deleteOne').mockResolvedValue({});
  await going(req, res, e => { throw e; });
  expect(res.status).toHaveBeenCalledWith(409);
  expect(Event.exists.mock.calls[1][0]).toMatchObject({ archivedAt: null, $or: expect.any(Array) });
  await going({ ...req, method: 'DELETE' }, res, e => { throw e; });
  expect(res.sendStatus).toHaveBeenCalledWith(204);
});
