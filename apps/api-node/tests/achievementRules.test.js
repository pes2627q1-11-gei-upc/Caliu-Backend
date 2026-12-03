import { jest } from '@jest/globals';
import Achievement from '../src/models/Achievement.js';
import Event from '../src/models/Event.js';
import Follow from '../src/models/Follow.js';
import Interaction from '../src/models/Interaction.js';
import { listAchievements } from '../src/controllers/achievements.controller.js';

afterEach(() => jest.restoreAllMocks());
it.each([[1, false], [2, true], [3, true]])('aplica el llindar amb %i exposicions', async (count, unlocked) => {
  jest.spyOn(Achievement, 'find').mockReturnValue({ sort: () => ({ lean: () => [{ _id: 'museum', metric: 'museums', target: 2 }] }) });
  jest.spyOn(Interaction, 'distinct').mockResolvedValue(['event']);
  jest.spyOn(Interaction, 'countDocuments').mockResolvedValue(0);
  jest.spyOn(Follow, 'countDocuments').mockResolvedValue(0);
  jest.spyOn(Event, 'countDocuments').mockImplementation(filter => ({
    collation: () => filter.$or[1].tags.$in.includes('Exposició') ? count : 0,
  }));
  const res = { json: jest.fn() };
  await listAchievements({ user: { _id: 'owner' } }, res, error => { throw error; });
  expect(Interaction.distinct).toHaveBeenCalledWith('eventId', { userId: 'owner', type: 'attended' });
  expect(res.json.mock.calls[0][0].items[0]).toMatchObject({ progress: Math.min(count, 2), unlocked });
});
