import { writesAccount } from '../services/accountWrites.js';
import { going } from '../controllers/going.controller.js';
import { Router } from 'express';
import { getEvent, listCategories, listLocations, listEvents, nearbyEvents, searchEvents } from '../controllers/events.controller.js';
import { getEventMobility } from '../controllers/mobility.controller.js';
import { checkIn } from '../controllers/checkIn.controller.js';

import { authenticateEventReader, noStore, requireAuth } from '../middlewares/auth.js';

const router = Router();

router.get('/', authenticateEventReader, listEvents);
router.get('/categories', listCategories); // ha d'anar ABANS de '/:id'
router.get('/locations', listLocations);
router.get('/search', searchEvents); // ha d'anar ABANS de '/:id'
router.get('/nearby', nearbyEvents); // ha d'anar ABANS de '/:id'
router.get('/:id/mobility', getEventMobility); // com arribar-hi (WayGo, #226)
router.route('/:id/going').all(noStore, requireAuth).get(going).put(writesAccount(going)).delete(going);
router.post('/:id/check-in', noStore, requireAuth, writesAccount(checkIn)); // assistència amb geolocalització (#244)
router.get('/:id', authenticateEventReader, getEvent);

export default router;
