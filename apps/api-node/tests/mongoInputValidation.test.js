import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import app from '../src/app.js';
import Event from '../src/models/Event.js';
import Interaction from '../src/models/Interaction.js';
import User from '../src/models/User.js';
import Session from '../src/models/Session.js';
import SessioXatbot from '../src/models/SessioXatbot.js';
import MissatgeXatbot from '../src/models/MissatgeXatbot.js';
import { addFavorite, removeFavorite, updateFavoriteAlerts, listUserFavorites } from '../src/controllers/favorites.controller.js';
import { listChatMessages } from '../src/controllers/chat.controller.js';
import { logout } from '../src/controllers/auth.controller.js';
import { authenticateAccessToken } from '../src/middlewares/auth.js';

const ID = '64b7f0c2a1b2c3d4e5f60718';
const SECRET = 'synthetic-mongo-validation-secret-at-least-32-bytes';
const originalSecret = process.env.JWT_SECRET;

beforeEach(() => {
  process.env.JWT_SECRET = SECRET;
  jest.spyOn(User, 'findById').mockReturnValue({ lean: async () => ({ _id: new mongoose.Types.ObjectId(ID) }) });
  jest.spyOn(User, 'exists').mockResolvedValue(null);
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(Session, 'deleteOne').mockResolvedValue({ deletedCount: 1 });
  jest.spyOn(Event, 'exists').mockResolvedValue(null);
  jest.spyOn(Interaction, 'updateOne').mockResolvedValue({ matchedCount: 1 });
  jest.spyOn(Interaction, 'deleteOne').mockResolvedValue({ deletedCount: 1 });
  jest.spyOn(Interaction, 'find');
  jest.spyOn(SessioXatbot, 'exists').mockResolvedValue(null);
  jest.spyOn(MissatgeXatbot, 'find');
});

afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});

const token = () => jwt.sign({ sub: ID, jti: 'a'.repeat(64) }, SECRET, {
  algorithm: 'HS256', issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
});

it.each([{ $ne: null }, [ID], null, 42])('POST preferit rebutja eventId %p abans de les dues consultes', async (eventId) => {
  const res = await request(app).post('/users/me/favorites')
    .auth(token(), { type: 'bearer' }).send({ eventId });
  expect(res.status).toBe(400);
  expect(Event.exists).not.toHaveBeenCalled();
  expect(Interaction.updateOne).not.toHaveBeenCalled();
});

// Els paràmetres de ruta HTTP són text. Invoquem també els handlers per provar
// objectes reals, sense confondre'ls amb la seva representació JSON dins la URL.
it.each([
  ['afegir preferit', addFavorite, { body: { eventId: { $ne: null } } }],
  ['eliminar preferit', removeFavorite, { params: { eventId: { $ne: null } } }],
  ['alertes de preferit', updateFavoriteAlerts, { params: { eventId: { $ne: null } }, body: { notificacionsActives: true } }],
  ['preferits públics', listUserFavorites, { params: { id: { $ne: null } } }],
  ['historial de xat', listChatMessages, { params: { id: { $ne: null } } }],
  ['logout', logout, { authSession: { jti: { $ne: null } } }],
])('%s rebutja un objecte sense executar consultes', async (_name, handler, fields) => {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const next = jest.fn();
  await handler({ user: { _id: ID }, ...fields }, res, next);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(next).not.toHaveBeenCalled();
  for (const modelMethod of [Event.exists, Interaction.updateOne, Interaction.deleteOne,
    Interaction.find, User.exists, Session.deleteOne, SessioXatbot.exists, MissatgeXatbot.find]) {
    expect(modelMethod).not.toHaveBeenCalled();
  }
});

it.each([{ $ne: null }, ['token']])('rebutja un token no textual %p abans de Mongo', async (value) => {
  await expect(authenticateAccessToken(value)).rejects.toMatchObject({ status: 400 });
  expect(User.findById).not.toHaveBeenCalled();
  expect(Session.exists).not.toHaveBeenCalled();
});

it('consulta la sessió amb strings validats encara que Mongo retorni un ObjectId', async () => {
  const auth = await authenticateAccessToken(token());
  expect(auth.user._id).toBeInstanceOf(mongoose.Types.ObjectId);
  expect(User.findById).toHaveBeenCalledWith(ID);
  expect(Session.exists).toHaveBeenCalledWith({
    userId: ID, jti: 'a'.repeat(64), expiresAt: { $gt: expect.any(Date) },
  });
});
