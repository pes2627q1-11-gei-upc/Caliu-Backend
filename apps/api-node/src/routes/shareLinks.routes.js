import { Router } from 'express';
import { postShareLink } from '../controllers/shareLinks.controller.js';
import { noStore, requireAuth } from '../middlewares/auth.js';
import { shareLinkRateLimiter } from '../middlewares/chatRateLimit.js';

const router = Router();

router.post('/', noStore, requireAuth, shareLinkRateLimiter, postShareLink); // crea un enllaç compartit (#341)

export default router;
