import { rateLimit, MemoryStore } from 'express-rate-limit';

export const EVENT_MESSAGE_LIMIT = 30;
export const RATE_LIMITED_MESSAGE = 'Has arribat al límit de missatges; torna-ho a provar més tard';

// Request limit per user and minute. Goes after requireAuth: the key is the user, not the IP.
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

// Chatbot: each message is a call to the language model.
export const chatRateLimiter = messageRateLimiter(10);
// «New conversation» has its own counter (#361): before, it shared the messages one and creating conversations
// used it up, so the user ran out of questions too early.
export const chatSessionRateLimiter = messageRateLimiter(10, undefined, 'Has creat massa converses; torna-ho a provar més tard');

// Event chat (#256): conversation between people, with more headroom. The counter is shared between
// POST /events/{id}/messages and the WebSocket, so the limit cannot be dodged by switching channel.
const eventMessageStore = new MemoryStore();
export const eventMessageRateLimiter = messageRateLimiter(EVENT_MESSAGE_LIMIT, eventMessageStore);

// For the WebSocket: counts a user message and says whether it is still within the limit.
export async function consumeEventMessageQuota(userId) {
  const { totalHits } = await eventMessageStore.increment(String(userId));
  return totalHits <= EVENT_MESSAGE_LIMIT;
}

// Shared links (#341): creating one is cheap, but each one takes a document forever.
export const SHARE_LINK_LIMIT = 10;
export const SHARE_LINK_RATE_LIMITED_MESSAGE = 'Has creat massa enllaços en poc temps; torna-ho a provar més tard';
export const shareLinkRateLimiter = messageRateLimiter(SHARE_LINK_LIMIT, undefined, SHARE_LINK_RATE_LIMITED_MESSAGE);
