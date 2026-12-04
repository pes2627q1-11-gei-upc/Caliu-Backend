import { jest } from '@jest/globals';
import User from '../src/models/User.js';
import { sendNotification } from '../src/services/notifications.js';

afterEach(() => jest.restoreAllMocks());
it.each([['actiu', true], ['desactivat', false], ['inexistent', false]])('filtra un destinatari %s', async (_label, enabled) => {
  const exists = jest.spyOn(User, 'exists').mockResolvedValue(enabled ? { _id: 'u' } : null);
  const transport = jest.fn();
  expect(await sendNotification('u', 'chatMessages', { text: 'hola' }, transport)).toBe(enabled);
  expect(exists).toHaveBeenCalledWith({ _id: 'u', 'settings.chatMessages': { $ne: false } });
  if (enabled) expect(transport).toHaveBeenCalledWith('u', { text: 'hola' });
  else expect(transport).not.toHaveBeenCalled();
});
it('rebutja categories desconegudes abans de consultar Mongo', async () => {
  const exists = jest.spyOn(User, 'exists');
  await expect(sendNotification('u', 'language', {}, jest.fn())).rejects.toThrow(TypeError);
  expect(exists).not.toHaveBeenCalled();
});
