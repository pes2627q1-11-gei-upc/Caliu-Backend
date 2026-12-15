import { jest } from '@jest/globals';
import Interaction from '../src/models/Interaction.js';
import { listGoing } from '../src/controllers/favorites.controller.js';

afterEach(() => jest.restoreAllMocks());
it('retorna els actes complets per ordre de marcatge amb el filtre d’arxivats', async () => {
  const lean = jest.fn().mockResolvedValue([{ eventId: { _id: 'evt', title: 'Concert', images: ['foto'], categories: ['Música'] } }, { eventId: null }]);
  const populate = jest.fn(() => ({ lean }));
  const sort = jest.fn(() => ({ populate }));
  const find = jest.spyOn(Interaction, 'find').mockReturnValue({ sort });
  const res = { json: jest.fn() };
  await listGoing({ user: { _id: 'me' } }, res, e => { throw e; });
  expect(find).toHaveBeenCalledWith({ userId: 'me', type: 'going' });
  expect(sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
  expect(populate).toHaveBeenCalledWith({ path: 'eventId', match: { archivedAt: null } });
  expect(res.json).toHaveBeenCalledWith({ items: [expect.objectContaining({ id: 'evt', images: ['foto'], categories: ['Música'] })] });
});
