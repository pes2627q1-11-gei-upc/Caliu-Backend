import jwt from 'jsonwebtoken';
import { WebSocket, WebSocketServer } from 'ws';
import { authenticateAccessToken } from '../middlewares/auth.js';
import { senderProfile } from '../services/eventMessages.js';
import { ConnectionRegistry } from './connectionRegistry.js';
import { createChatRooms } from './chatRooms.js';
import { logRealtimeError as logError } from './logRealtimeError.js';

// Servidor de temps real (#262): WebSocket a /ws amb el mateix JWT que l'API REST.
//
// El client s'autentica d'una d'aquestes dues maneres (la primera que arribi):
//   1. Capçalera `Authorization: Bearer <token>` a la petició d'upgrade (Android).
//   2. Primer missatge `{"type":"auth","token":"<token>"}` (Flutter Web: el navegador no permet capçaleres).
// Mai per query string: les URL acaben als logs dels proxies.
// Fins que l'autenticació no acaba, cap altre missatge es processa. Si falla, es tanca amb un codi 4xxx.
export const REALTIME_PATH = '/ws';

export const CLOSE = Object.freeze({
  AUTH_REQUIRED: { code: 4001, reason: 'Autenticació requerida' },
  MALFORMED_TOKEN: { code: 4002, reason: 'Token mal format' },
  TOKEN_EXPIRED: { code: 4003, reason: 'Token caducat' },
  INVALID_SESSION: { code: 4004, reason: 'Sessió no vàlida' },
  ACCOUNT_BLOCKED: { code: 4005, reason: 'Compte bloquejat' }, // #322
  AUTH_TIMEOUT: { code: 4008, reason: 'Temps d’autenticació esgotat' },
  INTERNAL_ERROR: { code: 1011, reason: 'Error intern del servidor' },
});

const DEFAULTS = Object.freeze({
  heartbeatIntervalMs: 30_000,
  authTimeoutMs: 10_000,
  maxPayloadBytes: 64 * 1024,
});

// Tres segments base64url (capçalera.cos.signatura); la resta es rebutja abans de tocar jsonwebtoken.
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const BEARER = /^Bearer ([^\s]+)$/i;

function closeWith(ws, { code, reason }) {
  if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(code, reason);
}

function classifyAuthError(err) {
  if (err?.status !== 401) return CLOSE.INTERNAL_ERROR;
  return err.cause instanceof jwt.TokenExpiredError ? CLOSE.TOKEN_EXPIRED : CLOSE.INVALID_SESSION;
}

// Retorna el token de l'auth inicial o null si el missatge no ho és.
function parseAuthMessage(data, isBinary) {
  if (isBinary) return null;
  try {
    const message = JSON.parse(data.toString('utf8'));
    return message?.type === 'auth' && typeof message.token === 'string' ? message.token : null;
  } catch {
    return null;
  }
}

/**
 * Enganxa el servidor WebSocket a un servidor HTTP ja creat (el d'Express a server.js).
 * Retorna el registre de connexions, `broadcastToRoom` (#263) per difondre a una sala des d'altres mòduls
 * i `close()` per aturar-lo.
 */
export function attachRealtimeServer(httpServer, options = {}) {
  const { heartbeatIntervalMs, authTimeoutMs, maxPayloadBytes } = { ...DEFAULTS, ...options };
  const registry = new ConnectionRegistry();
  const chatRooms = createChatRooms(registry);
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxPayloadBytes });

  function onUpgrade(req, socket, head) {
    if ((req.url ?? '').split('?')[0] !== REALTIME_PATH) {
      socket.on('error', () => {});
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  }

  async function authenticate(ws, token) {
    ws.authState = 'authenticating';
    if (!JWT_SHAPE.test(token)) return closeWith(ws, CLOSE.MALFORMED_TOKEN);

    let auth;
    try {
      auth = await authenticateAccessToken(token);
    } catch (err) {
      const close = classifyAuthError(err);
      if (close === CLOSE.INTERNAL_ERROR) logError('error en autenticar', err);
      return closeWith(ws, close);
    }
    // El client pot haver marxat mentre consultàvem MongoDB.
    if (ws.readyState !== WebSocket.OPEN) return;
    if (!auth) return closeWith(ws, CLOSE.INVALID_SESSION);

    clearTimeout(ws.authTimer);
    ws.authState = 'authenticated';
    ws.userId = String(auth.user._id);
    ws.sessionJti = auth.payload.jti;
    // Perfil públic de l'emissor per als missatges del xat (#263); mai el correu.
    ws.profile = senderProfile(auth.user);
    registry.add(ws.userId, ws);
    // El socket no pot sobreviure al token: es tanca quan caduca i el client s'ha de reconnectar amb un de nou.
    ws.expiryTimer = setTimeout(() => closeWith(ws, CLOSE.TOKEN_EXPIRED), Math.max(0, auth.payload.exp * 1000 - Date.now()));
    ws.send(JSON.stringify({ type: 'auth_ok', userId: ws.userId }));
  }

  function startAuthentication(ws, token) {
    authenticate(ws, token).catch((err) => {
      logError('error inesperat en autenticar', err);
      closeWith(ws, CLOSE.INTERNAL_ERROR);
    });
  }

  wss.on('connection', (ws, req) => {
    ws.authState = 'pending';
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    // Un frame invàlid o massa gran emet 'error' i `ws` tanca el socket; sense listener tombaria el procés.
    ws.on('error', (err) => logError('error de socket', err));
    ws.on('close', () => {
      clearTimeout(ws.authTimer);
      clearTimeout(ws.expiryTimer);
      if (ws.userId) registry.remove(ws.userId, ws);
    });
    ws.authTimer = setTimeout(() => closeWith(ws, CLOSE.AUTH_TIMEOUT), authTimeoutMs);

    ws.on('message', (data, isBinary) => {
      if (ws.authState === 'pending') {
        const token = parseAuthMessage(data, isBinary);
        if (!token) return closeWith(ws, CLOSE.AUTH_REQUIRED);
        startAuthentication(ws, token);
      } else if (ws.authState === 'authenticated') {
        chatRooms.handleClientMessage(ws, data, isBinary);
      }
      // 'authenticating': es descarta.
    });

    const header = req.headers.authorization;
    if (header !== undefined) {
      const match = BEARER.exec(header);
      if (!match) return closeWith(ws, CLOSE.MALFORMED_TOKEN);
      startAuthentication(ws, match[1]);
    }
  });

  // Heartbeat: qui no respon el ping abans del següent cicle es considera mort i es talla.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, heartbeatIntervalMs);
  heartbeat.unref();

  httpServer.on('upgrade', onUpgrade);

  return {
    registry,
    wss,
    broadcastToRoom: chatRooms.broadcastToRoom,
    // Tanca totes les connexions d'un usuari (p. ex. en bloquejar-lo, #322). Retorna quantes n'ha tancat.
    closeUserSockets(userId, close = CLOSE.INVALID_SESSION) {
      const sockets = registry.getSockets(userId);
      for (const ws of sockets) closeWith(ws, close);
      return sockets.length;
    },
    close() {
      clearInterval(heartbeat);
      httpServer.off('upgrade', onUpgrade);
      for (const ws of wss.clients) ws.terminate();
      return new Promise((resolve) => wss.close(() => resolve()));
    },
  };
}
