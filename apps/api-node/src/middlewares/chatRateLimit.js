import { rateLimit, MemoryStore } from 'express-rate-limit';

export const EVENT_MESSAGE_LIMIT = 30;
export const RATE_LIMITED_MESSAGE = 'Has arribat al límit de missatges; torna-ho a provar més tard';

// Límit de peticions per usuari i minut. Va després de requireAuth: la clau és l'usuari, no la IP.
function messageRateLimiter(limit, store, error = RATE_LIMITED_MESSAGE) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit,
    keyGenerator: (req) => String(req.user._id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error, code: 'RATE_LIMITED' },
    ...(store ? { store } : {}),
  });
}

// Xatbot: cada missatge és una crida al model de llenguatge.
export const chatRateLimiter = messageRateLimiter(10);
// «Nova conversa» té el seu propi comptador (#361): abans compartia el dels missatges i crear converses en
// gastava, de manera que l'usuari es quedava sense poder preguntar abans d'hora.
export const chatSessionRateLimiter = messageRateLimiter(10, undefined, 'Has creat massa converses; torna-ho a provar més tard');

// Xat d'un esdeveniment (#256): conversa entre persones, amb més marge. El comptador és compartit entre
// POST /events/{id}/messages i el WebSocket, perquè no es pugui esquivar el límit canviant de canal.
const eventMessageStore = new MemoryStore();
export const eventMessageRateLimiter = messageRateLimiter(EVENT_MESSAGE_LIMIT, eventMessageStore);

// Per al WebSocket: compta un missatge de l'usuari i diu si encara és dins del límit.
export async function consumeEventMessageQuota(userId) {
  const { totalHits } = await eventMessageStore.increment(String(userId));
  return totalHits <= EVENT_MESSAGE_LIMIT;
}

// Enllaços compartits (#341): crear-ne un és barat, però cada un ocupa un document per sempre.
export const SHARE_LINK_LIMIT = 10;
export const SHARE_LINK_RATE_LIMITED_MESSAGE = 'Has creat massa enllaços en poc temps; torna-ho a provar més tard';
export const shareLinkRateLimiter = messageRateLimiter(SHARE_LINK_LIMIT, undefined, SHARE_LINK_RATE_LIMITED_MESSAGE);
