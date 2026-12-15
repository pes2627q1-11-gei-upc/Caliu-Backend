import { writesAccount } from '../services/accountWrites.js';
import { Router } from 'express';
import { noStore, requireAdmin, requireAuth } from '../middlewares/auth.js';
import {
  blockUser, listModerationActions, listUserModerationActions, unblockUser, validateTarget,
} from '../controllers/moderation.controller.js';
import { listUsers } from '../controllers/adminUsers.controller.js';
import { getStats } from '../controllers/adminStats.controller.js';

// Moderation (HU #235) and admin panel (HU #237) endpoints. Everything mounted here requires a valid session (401) and the
// administrator role (403, #321), also routes that do not exist: a normal user cannot know which ones exist.
const router = Router();
router.use(noStore, requireAuth, requireAdmin);

router.get('/stats', getStats); // #334
router.get('/users', listUsers); // #332
router.post('/users/:id/block', validateTarget, writesAccount(blockUser, true)); // #322
router.post('/users/:id/unblock', validateTarget, writesAccount(unblockUser, true)); // #322
router.get('/users/:id/moderation-actions', validateTarget, listUserModerationActions); // #333
router.get('/moderation-actions', listModerationActions); // #324, filters from #333

export default router;
