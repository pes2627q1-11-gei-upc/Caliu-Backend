import { Router } from 'express';
import { noStore, requireAdmin, requireAuth } from '../middlewares/auth.js';

// Endpoints de moderació (HU #235). Tot el que es munti aquí exigeix sessió vàlida (401) i rol
// d'administrador (403, #321), també les rutes que no existeixen: un usuari normal no pot saber quines n'hi ha.
const router = Router();
router.use(noStore, requireAuth, requireAdmin);

export default router;
