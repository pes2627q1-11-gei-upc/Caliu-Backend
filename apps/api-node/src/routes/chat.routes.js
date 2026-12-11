import { writesAccount } from '../services/accountWrites.js';
import { Router } from 'express';
import {
  createChatSession, listChatMessages, listChatSessions, postChatMessage,
} from '../controllers/chat.controller.js';
import { noStore, requireAuth } from '../middlewares/auth.js';
import { chatRateLimiter, chatSessionRateLimiter } from '../middlewares/chatRateLimit.js';

const router = Router();
router.use(noStore, requireAuth);
// Els límits de 10 per minut només compten les peticions que creen dades (o criden Gemini): consultar
// l'historial no gasta missatges. Crear converses i enviar missatges tenen comptadors separats (#361).
router.get('/sessions', listChatSessions);
router.get('/sessions/:id/messages', listChatMessages);
router.post('/sessions', chatSessionRateLimiter, writesAccount(createChatSession));
router.post('/messages', chatRateLimiter, writesAccount(postChatMessage));

export default router;
