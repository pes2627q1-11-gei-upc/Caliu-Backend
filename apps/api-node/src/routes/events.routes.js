import { writesAccount } from '../services/accountWrites.js';
import { going } from '../controllers/going.controller.js';
import { Router } from 'express';
import { getEvent, listCategories, listLocations, listEvents, nearbyEvents, searchEvents } from '../controllers/events.controller.js';
import { getEventMobility } from '../controllers/mobility.controller.js';
import { checkIn, getCheckInStatus } from '../controllers/checkIn.controller.js';
import { deleteMessage, getEventChat, listMessages, postEventMessage } from '../controllers/eventMessages.controller.js';
import { eventMessageRateLimiter } from '../middlewares/chatRateLimit.js';

import { authenticateEventReader, noStore, requireAuth } from '../middlewares/auth.js';

const router = Router();

router.get('/', authenticateEventReader, listEvents);
router.get('/categories', listCategories); // ha d'anar ABANS de '/:id'
router.get('/locations', listLocations);
router.get('/search', searchEvents); // ha d'anar ABANS de '/:id'
router.get('/nearby', nearbyEvents); // ha d'anar ABANS de '/:id'
router.get('/:id/mobility', getEventMobility); // com arribar-hi (WayGo, #226)
router.route('/:id/going').all(noStore, requireAuth).get(going).put(writesAccount(going)).delete(going);
router.route('/:id/check-in').all(noStore, requireAuth)
  .get(getCheckInStatus) // si ja hi ha fet check-in (seguiment de #434)
  .post(writesAccount(checkIn)); // assistència amb geolocalització (#244)
router.get('/:id/chat', noStore, requireAuth, getEventChat); // accés a la sala de xat (#253)
router.route('/:id/messages').all(noStore, requireAuth)
  .get(listMessages) // historial paginat (#257)
  .post(eventMessageRateLimiter, writesAccount(postEventMessage)); // xat de l'esdeveniment (#256)
router.delete('/:id/messages/:messageId', noStore, requireAuth, deleteMessage); // esborrat lògic d'un missatge propi (#266)
router.get('/:id', authenticateEventReader, getEvent);

export default router;
