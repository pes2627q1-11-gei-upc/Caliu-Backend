import { jest } from '@jest/globals';
import { patchSettings } from '../src/controllers/settings.controller.js';
import User from '../src/models/User.js';

afterEach(() => jest.restoreAllMocks());
it('només actualitza la categoria indicada del compte autenticat', async () => {
  const update = jest.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({ settings: { chatMessages: false } });
  const res = { json: jest.fn() };
  await patchSettings({ user: { _id: 'usuari' }, body: { chatMessages: false } }, res, e => { throw e; });
  expect(update.mock.calls[0].slice(0, 2)).toEqual(['usuari', { $set: { 'settings.chatMessages': false } }]);
  expect(res.json.mock.calls[0][0]).toMatchObject({ nearbyEvents: true, chatMessages: false });
});
