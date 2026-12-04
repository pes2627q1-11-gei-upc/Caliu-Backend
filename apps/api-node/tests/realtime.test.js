import { jest } from '@jest/globals';
import { WebSocket } from 'ws';
import jwt from 'jsonwebtoken';
import User from '../src/models/User.js';
import Session from '../src/models/Session.js';
import { CLOSE, REALTIME_PATH } from '../src/sockets/realtime.js';
import { signTestToken, TEST_SECRET, useRealtimeServer } from './realtimeTestServer.js';

// #262: servidor WebSocket amb JWT. Servidor HTTP real en un port efímer; models simulats, cap MongoDB.
const ID = '64b7f0c2a1b2c3d4e5f60718';
const JTI = 'b'.repeat(64);
const rt = useRealtimeServer({ heartbeatIntervalMs: 100, authTimeoutMs: 300, maxPayloadBytes: 1024 });
let user;

const token = (options = {}, secret) => signTestToken({ subject: ID, jti: JTI, secret, ...options });

function connect({ path = REALTIME_PATH, headers, ...options } = {}) {
  const ws = new WebSocket(`${rt.url}${path}`, { headers, ...options });
  ws.on('error', () => {}); // els tests miren el tancament, no l'error del client
  rt.clients.push(ws);
  return ws;
}

const bearer = (value) => ({ Authorization: `Bearer ${value}` });

function nextClose(ws) {
  return new Promise((resolve) => {
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString('utf8') }));
  });
}

function nextMessage(ws) {
  return new Promise((resolve, reject) => {
    ws.once('message', (data) => resolve(JSON.parse(data.toString('utf8'))));
    ws.once('close', (code) => reject(new Error(`tancat amb ${code} abans del missatge`)));
  });
}

async function expectClosedWith(ws, expected) {
  await expect(nextClose(ws)).resolves.toEqual({ code: expected.code, reason: expected.reason });
}

// El 'close' del servidor pot arribar just després del del client: esperem que el registre es buidi.
async function waitFor(condition, timeoutMs = 2000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('condició no complerta a temps');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

beforeEach(() => {
  user = { _id: ID, username: 'Prova_42', sessionVersion: 0 };
  jest.spyOn(User, 'findById').mockImplementation(() => ({ lean: async () => user }));
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('#262 connexió vàlida', () => {
  it('accepta un JWT vàlid a la capçalera Authorization i associa el socket a l’usuari', async () => {
    const ws = connect({ headers: bearer(token()) });
    await expect(nextMessage(ws)).resolves.toEqual({ type: 'auth_ok', userId: ID });
    expect(rt.realtime.registry.isConnected(ID)).toBe(true);
    const [socket] = rt.realtime.registry.getSockets(ID);
    expect(socket.userId).toBe(ID);
    expect(socket.sessionJti).toBe(JTI);
    expect(Session.exists).toHaveBeenCalledWith(expect.objectContaining({ jti: JTI, userId: ID }));
  });

  it('accepta el token al primer missatge (clients sense capçaleres, com Flutter Web)', async () => {
    const ws = connect();
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: token() })));
    await expect(nextMessage(ws)).resolves.toEqual({ type: 'auth_ok', userId: ID });
    expect(rt.realtime.registry.isConnected(ID)).toBe(true);
  });

  it('manté diverses connexions del mateix usuari i neteja el registre en desconnectar', async () => {
    const first = connect({ headers: bearer(token()) });
    const second = connect({ headers: bearer(token()) });
    await Promise.all([nextMessage(first), nextMessage(second)]);
    expect(rt.realtime.registry.getSockets(ID)).toHaveLength(2);

    first.close();
    await waitFor(() => rt.realtime.registry.getSockets(ID).length === 1);
    second.close();
    await waitFor(() => !rt.realtime.registry.isConnected(ID));
    expect(rt.realtime.registry.userCount).toBe(0);
  });

  it('tanca la connexió quan el token caduca', async () => {
    const ws = connect({ headers: bearer(token({ expiresIn: 2 })) });
    await nextMessage(ws);
    await expectClosedWith(ws, CLOSE.TOKEN_EXPIRED);
    await waitFor(() => !rt.realtime.registry.isConnected(ID));
  });
});

describe('#262 token absent', () => {
  it('tanca amb 4001 si el primer missatge no porta token', async () => {
    const ws = connect();
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth' })));
    await expectClosedWith(ws, CLOSE.AUTH_REQUIRED);
  });

  it('tanca amb 4001 si s’envia qualsevol altre missatge abans d’autenticar-se', async () => {
    const ws = connect();
    ws.on('open', () => ws.send('hola'));
    await expectClosedWith(ws, CLOSE.AUTH_REQUIRED);
    expect(rt.realtime.registry.userCount).toBe(0);
  });

  it('tanca amb 4008 si no arriba cap token a temps', async () => {
    const ws = connect();
    await expectClosedWith(ws, CLOSE.AUTH_TIMEOUT);
  });
});

describe('#262 token mal format', () => {
  it.each([
    ['capçalera que no és Bearer', { headers: { Authorization: 'Basic abc' } }],
    ['Bearer amb un valor que no és un JWT', { headers: bearer('no-es-un-jwt') }],
  ])('tanca amb 4002: %s', async (_name, options) => {
    const ws = connect(options);
    await expectClosedWith(ws, CLOSE.MALFORMED_TOKEN);
    expect(User.findById).not.toHaveBeenCalled();
  });
});

describe('#262 token caducat', () => {
  it('tanca amb 4003 si el token ja ha caducat', async () => {
    const expired = token({ expiresIn: -10 });
    const ws = connect({ headers: bearer(expired) });
    await expectClosedWith(ws, CLOSE.TOKEN_EXPIRED);
    expect(rt.realtime.registry.userCount).toBe(0);
  });
});

describe('#262 firma o sessió no vàlides', () => {
  describe.each(['capçalera', 'primer missatge'])('claims invàlids per %s', (transport) => {
    it.each([
      ['sub', { $ne: null }], ['jti', { $ne: null }],
      ['sub', [ID]], ['jti', [JTI]],
    ])('tanca amb 4004 per %s=%p sense consultar Mongo ni registrar un error intern', async (claim, value) => {
      const malformed = jwt.sign({ sub: ID, jti: JTI, [claim]: value }, TEST_SECRET, {
        algorithm: 'HS256', issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
      });
      const ws = transport === 'capçalera' ? connect({ headers: bearer(malformed) }) : connect();
      if (transport === 'primer missatge') {
        ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: malformed })));
      }
      await expectClosedWith(ws, CLOSE.INVALID_SESSION);
      expect(User.findById).not.toHaveBeenCalled();
      expect(Session.exists).not.toHaveBeenCalled();
      expect(console.error).not.toHaveBeenCalled();
      expect(rt.realtime.registry.userCount).toBe(0);
    });
  });

  it('tanca amb 4004 si el token està signat amb una altra clau', async () => {
    const forged = token({}, 'una-altra-clau-que-no-es-la-del-servidor-32b');
    const ws = connect({ headers: bearer(forged) });
    await expectClosedWith(ws, CLOSE.INVALID_SESSION);
    expect(User.findById).not.toHaveBeenCalled();
  });

  it('tanca amb 4004 si la sessió s’ha revocat (logout)', async () => {
    Session.exists.mockResolvedValue(null);
    const ws = connect({ headers: bearer(token()) });
    await expectClosedWith(ws, CLOSE.INVALID_SESSION);
  });

  it('tanca amb 4004 si l’usuari ha invalidat les sessions (sessionVersion)', async () => {
    user = { ...user, sessionVersion: 1 };
    const ws = connect({ headers: bearer(token()) });
    await expectClosedWith(ws, CLOSE.INVALID_SESSION);
  });
});

describe('#262 robustesa i cicle de vida', () => {
  it('tanca amb 1011 si MongoDB falla, sense tombar el servidor', async () => {
    Session.exists.mockRejectedValueOnce(new Error('Mongo unavailable'));
    const failing = connect({ headers: bearer(token()) });
    await expectClosedWith(failing, CLOSE.INTERNAL_ERROR);
    expect(console.error).toHaveBeenCalledWith('Temps real: error en autenticar', expect.not.stringContaining('Mongo'));

    const ws = connect({ headers: bearer(token()) });
    await expect(nextMessage(ws)).resolves.toEqual({ type: 'auth_ok', userId: ID });
  });

  it('un missatge massa gran només tanca aquell socket (1009)', async () => {
    const ws = connect({ headers: bearer(token()) });
    await nextMessage(ws);
    ws.send('x'.repeat(2048));
    await expect(nextClose(ws)).resolves.toMatchObject({ code: 1009 });
    await waitFor(() => !rt.realtime.registry.isConnected(ID));

    const other = connect({ headers: bearer(token()) });
    await expect(nextMessage(other)).resolves.toEqual({ type: 'auth_ok', userId: ID });
  });

  it('el heartbeat talla les connexions que no responen al ping', async () => {
    const ws = connect({ headers: bearer(token()), autoPong: false });
    await nextMessage(ws);
    await expect(nextClose(ws)).resolves.toMatchObject({ code: 1006 });
    await waitFor(() => !rt.realtime.registry.isConnected(ID));
  });

  it('el heartbeat manté les connexions que responen al ping', async () => {
    const ws = connect({ headers: bearer(token()) });
    await nextMessage(ws);
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(rt.realtime.registry.isConnected(ID)).toBe(true);
  });

  it('rebutja l’upgrade a una ruta que no és /ws', async () => {
    const ws = connect({ path: '/altra-ruta', headers: bearer(token()) });
    const status = await new Promise((resolve) => {
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
    });
    expect(status).toBe(404);
  });

  it('les rutes HTTP de l’API segueixen funcionant al mateix servidor', async () => {
    const res = await fetch(`http://127.0.0.1:${rt.server.address().port}/health`);
    expect(res.status).toBe(200);
  });
});
