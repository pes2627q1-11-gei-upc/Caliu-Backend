import { jest } from '@jest/globals';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import { attachRealtimeServer } from '../src/sockets/realtime.js';

// Utilities shared by the real-time tests (#262, #263). It is not a test: Jest only runs *.test.js.
export const TEST_SECRET = 'caliu-test-only-secret-with-at-least-32-bytes';

export function signTestToken({ subject, jti = randomBytes(32).toString('hex'), secret = TEST_SECRET, ...options }) {
  return jwt.sign({ jti, sessionVersion: 0 }, secret, {
    algorithm: 'HS256', subject, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600, ...options,
  });
}

/**
 * Registers the Jest hooks: test JWT during the suite and a new HTTP + WebSocket server on an
 * ephemeral port for each test. Returns an object filled in each test (`server`, `realtime`, `url`) where
 * clients must be added (`clients`) so they are closed at the end. It also restores all mocks.
 */
export function useRealtimeServer(options) {
  const env = { secret: process.env.JWT_SECRET, ttl: process.env.JWT_TTL_SECONDS };
  const state = { clients: [] };

  beforeAll(() => {
    process.env.JWT_SECRET = TEST_SECRET;
    process.env.JWT_TTL_SECONDS = '3600';
  });

  beforeEach(async () => {
    state.server = http.createServer(app);
    state.realtime = attachRealtimeServer(state.server, options);
    await new Promise((resolve) => state.server.listen(0, '127.0.0.1', resolve));
    state.url = `ws://127.0.0.1:${state.server.address().port}`;
  });

  afterEach(async () => {
    for (const ws of state.clients.splice(0)) ws.terminate();
    await state.realtime.close();
    await new Promise((resolve) => state.server.close(resolve));
    jest.restoreAllMocks();
  });

  afterAll(() => {
    if (env.secret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = env.secret;
    if (env.ttl === undefined) delete process.env.JWT_TTL_SECONDS;
    else process.env.JWT_TTL_SECONDS = env.ttl;
  });

  return state;
}
