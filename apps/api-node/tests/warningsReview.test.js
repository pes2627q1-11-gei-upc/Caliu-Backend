import { jest } from '@jest/globals';
import { createWarning, readWarning } from '../src/controllers/warnings.controller.js';
import Warning from '../src/models/Warning.js';
import User from '../src/models/User.js';
import AccioModeracio from '../src/models/AccioModeracio.js';

afterEach(() => jest.restoreAllMocks());
it('només un administrador pot crear un avís i només el destinatari el pot llegir', async () => {
  const id = '64b7f0c2a1b2c3d4e5f60718';
  const req = { user: { _id: 'persona', role: 'user' }, params: { id }, body: { text: 'Avís' } };
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), sendStatus: jest.fn() };
  const create = jest.spyOn(Warning, 'create').mockResolvedValue({ _id: id });
  jest.spyOn(AccioModeracio, 'create').mockImplementation(async (data) => ({ _id: 'entrada', ...data })); // registre (#324)
  await createWarning(req, res, e => { throw e; });
  expect(res.status).toHaveBeenCalledWith(403);
  expect(create).not.toHaveBeenCalled();
  req.user.role = 'admin';
  jest.spyOn(User, 'exists').mockResolvedValue(true);
  await createWarning(req, res, e => { throw e; });
  expect(create).toHaveBeenCalledWith({ recipient: id, sender: 'persona', text: 'Avís' });
  const update = jest.spyOn(Warning, 'updateOne').mockResolvedValue({ matchedCount: 0 });
  await readWarning(req, res, e => { throw e; });
  expect(update.mock.calls[0][0]).toEqual({ _id: id, recipient: 'persona' });
  expect(res.sendStatus).toHaveBeenCalledWith(404);
});
