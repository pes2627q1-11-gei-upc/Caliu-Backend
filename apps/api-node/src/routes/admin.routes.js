import { writesAccount } from '../services/accountWrites.js';
import { Router } from 'express';
import { noStore, requireAdmin, requireAuth } from '../middlewares/auth.js';
import {
  blockUser, listModerationActions, listUserModerationActions, unblockUser, validateTarget,
} from '../controllers/moderation.controller.js';
import { listUsers } from '../controllers/adminUsers.controller.js';
import { getStats } from '../controllers/adminStats.controller.js';

// Endpoints de moderació (HU #235) i del panell d'administració (HU #237). Tot el que es munti aquí exigeix sessió vàlida (401) i rol
// d'administrador (403, #321), també les rutes que no existeixen: un usuari normal no pot saber quines n'hi ha.
const router = Router();
router.use(noStore, requireAuth, requireAdmin);

router.get('/stats', getStats); // #334
router.get('/users', listUsers); // #332
router.post('/users/:id/block', validateTarget, writesAccount(blockUser, true)); // #322
router.post('/users/:id/unblock', validateTarget, writesAccount(unblockUser, true)); // #322
router.get('/users/:id/moderation-actions', validateTarget, listUserModerationActions); // #333
router.get('/moderation-actions', listModerationActions); // #324, filtres de #333

export default router;
