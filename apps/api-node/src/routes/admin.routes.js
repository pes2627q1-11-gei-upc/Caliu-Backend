import { Router } from 'express';
import { noStore, requireAdmin, requireAuth } from '../middlewares/auth.js';
import {
  blockUser, listModerationActions, unblockUser, validateTarget,
} from '../controllers/moderation.controller.js';

// Endpoints de moderació (HU #235). Tot el que es munti aquí exigeix sessió vàlida (401) i rol
// d'administrador (403, #321), també les rutes que no existeixen: un usuari normal no pot saber quines n'hi ha.
const router = Router();
router.use(noStore, requireAuth, requireAdmin);

router.post('/users/:id/block', validateTarget, blockUser); // #322
router.post('/users/:id/unblock', validateTarget, unblockUser); // #322
router.get('/moderation-actions', listModerationActions); // #324

export default router;
