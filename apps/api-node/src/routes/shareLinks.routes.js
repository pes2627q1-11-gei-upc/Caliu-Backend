import { writesAccount } from '../services/accountWrites.js';
import { Router } from 'express';
import { getShareLink, postShareLink } from '../controllers/shareLinks.controller.js';
import { noStore, requireAuth } from '../middlewares/auth.js';
import { shareLinkRateLimiter } from '../middlewares/chatRateLimit.js';

const router = Router();

router.post('/', noStore, requireAuth, shareLinkRateLimiter, writesAccount(postShareLink)); // creates a shared link (#341)
router.get('/:code', getShareLink); // public query, without session or personal data (#342)

export default router;
