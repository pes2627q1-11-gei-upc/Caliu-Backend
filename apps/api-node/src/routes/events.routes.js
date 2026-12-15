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
router.get('/categories', listCategories); // must go BEFORE '/:id'
router.get('/locations', listLocations);
router.get('/search', searchEvents); // must go BEFORE '/:id'
router.get('/nearby', nearbyEvents); // must go BEFORE '/:id'
router.get('/:id/mobility', getEventMobility); // how to get there (WayGo, #226)
router.route('/:id/going').all(noStore, requireAuth).get(going).put(writesAccount(going)).delete(going);
router.route('/:id/check-in').all(noStore, requireAuth)
  .get(getCheckInStatus) // whether they have already checked in (follow-up of #434)
  .post(writesAccount(checkIn)); // attendance with geolocation (#244)
router.get('/:id/chat', noStore, requireAuth, getEventChat); // access to the chat room (#253)
router.route('/:id/messages').all(noStore, requireAuth)
  .get(listMessages) // paginated history (#257)
  .post(eventMessageRateLimiter, writesAccount(postEventMessage)); // event chat (#256)
router.delete('/:id/messages/:messageId', noStore, requireAuth, deleteMessage); // soft delete of an own message (#266)
router.get('/:id', authenticateEventReader, getEvent);

export default router;
