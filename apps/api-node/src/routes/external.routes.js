import { Router } from 'express';
import { listExternalEvents } from '../controllers/external.controller.js';
import { createApiKeyAuth, parseApiKeys } from '../middlewares/apiKeyAuth.js';

// API key of external clients (#212). If EXTERNAL_API_KEYS is misconfigured, only the
// external API is disabled (503) and it is noted in the logs: the mobile app API must
// keep working. The error message includes no key.
export function externalApiAuth(keys = process.env.EXTERNAL_API_KEYS) {
  try {
    return createApiKeyAuth(parseApiKeys(keys));
  } catch (err) {
    console.error(`API externa desactivada: ${err.message}`);
    return (_req, res) => res.status(503).json({ error: 'API externa no disponible' });
  }
}

// API for external clients (other PES teams). All routes require X-API-Key.
const router = Router();
router.use(externalApiAuth());
router.get('/events', listExternalEvents);

export default router;
