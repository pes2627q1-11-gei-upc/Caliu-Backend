import { jest } from '@jest/globals';
import User from '../src/models/User.js';
import { getPreferences, replacePreferences } from '../src/controllers/users.controller.js';

afterEach(() => jest.restoreAllMocks());
it('només escriu les etiquetes al compte autenticat', async () => {
  const users = [{ _id: 'a', preferences: [] }, { _id: 'b', preferences: [], tags: ['jazz'] }];
  jest.spyOn(User, 'findOneAndUpdate').mockImplementation(({ _id }, { $set }) =>
    Object.assign(users.find(user => user._id === _id), $set));
  const res = { json: jest.fn() };
  await replacePreferences({ user: users[0], body: { preferences: [], tags: [' Teatre '] } }, res, e => { throw e; });
  expect(res.json.mock.lastCall[0].tags).toEqual(['teatre']);
  getPreferences({ user: users[1] }, res);
  expect(res.json.mock.lastCall[0].tags).toEqual(['jazz']);
});
