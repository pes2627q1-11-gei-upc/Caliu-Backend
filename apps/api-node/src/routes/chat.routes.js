import { writesAccount } from '../services/accountWrites.js';
import { Router } from 'express';
import {
  createChatSession, listChatMessages, listChatSessions, postChatMessage,
} from '../controllers/chat.controller.js';
import { noStore, requireAuth } from '../middlewares/auth.js';
import { chatRateLimiter, chatSessionRateLimiter } from '../middlewares/chatRateLimit.js';

const router = Router();
router.use(noStore, requireAuth);
// The 10-per-minute limits only count requests that create data (or call Gemini): querying
// the history does not use up messages. Creating conversations and sending messages have separate counters (#361).
router.get('/sessions', listChatSessions);
router.get('/sessions/:id/messages', listChatMessages);
router.post('/sessions', chatSessionRateLimiter, writesAccount(createChatSession));
router.post('/messages', chatRateLimiter, writesAccount(postChatMessage));

export default router;
