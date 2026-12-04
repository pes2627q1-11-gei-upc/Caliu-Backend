import { rateLimit } from 'express-rate-limit';

// Límit de missatges per usuari i minut. Va després de requireAuth: la clau és l'usuari, no la IP.
function messageRateLimiter(limit) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit,
    keyGenerator: (req) => String(req.user._id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Has arribat al límit de missatges; torna-ho a provar més tard', code: 'RATE_LIMITED' },
  });
}

// Xatbot: cada missatge és una crida al model de llenguatge.
export const chatRateLimiter = messageRateLimiter(10);
// Xat d'un esdeveniment (#256): conversa entre persones, amb més marge.
export const eventMessageRateLimiter = messageRateLimiter(30);
