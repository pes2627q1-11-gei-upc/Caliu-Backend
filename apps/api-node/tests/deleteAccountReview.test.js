import bcrypt from 'bcryptjs';
import { jest } from '@jest/globals';
import { OAuth2Client } from 'google-auth-library';
import { deleteAccount } from '../src/controllers/deleteAccount.controller.js';
import User from '../src/models/User.js';
import { confirmAccount } from '../src/services/reauthenticate.js';

afterEach(() => jest.restoreAllMocks());
it('rebutja el JWT de sessió sense confirmació abans de la cascada', async () => {
  jest.spyOn(User, 'findById').mockReturnValue({ select: async () => ({}) });
  const remove = jest.spyOn(User, 'deleteOne');
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await deleteAccount({ user: { _id: 'a' }, body: {} }, res, e => { throw e; });
  expect(res.status).toHaveBeenCalledWith(403);
  expect(remove).not.toHaveBeenCalled();
});
it.each([['altre', 0, false], ['meu', 310, false], ['meu', -60, false], ['meu', 10, true]])('comprova identitat i antiguitat del token Google (%s, %i)', async (sub, age, allowed) => {
  process.env.GOOGLE_WEB_CLIENT_ID = 'web-test';
  jest.spyOn(User, 'findById').mockReturnValue({ select: async () => ({ googleSubject: 'meu' }) });
  jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({ getPayload: () => ({ sub, iat: Math.floor(Date.now() / 1000) - age }) });
  expect(await confirmAccount('a', { idToken: 'token' })).toBe(allowed);
});

it('només confirma la contrasenya correcta del compte local', async () => {
  const passwordHash = await bcrypt.hash('correcta-123', 4);
  jest.spyOn(User, 'findById').mockReturnValue({ select: async () => ({ passwordHash }) });
  for (const password of ['incorrecta', {}, 'correcta-123']) {
    expect(await confirmAccount('a', { password })).toBe(password === 'correcta-123');
  }
});
