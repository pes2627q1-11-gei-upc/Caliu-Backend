import { createAuthLimiter } from '../middlewares/authRateLimit.js';
import { writesAccount } from '../services/accountWrites.js';
import { calendar } from '../controllers/calendar.controller.js';
import { registerDevice, unregisterDevice } from '../controllers/devices.controller.js';
import { getSettings, patchSettings } from '../controllers/settings.controller.js';
import { deleteLocation, putLocation } from '../controllers/location.controller.js';
import { deleteAccount } from '../controllers/deleteAccount.controller.js';
import { createWarning, pendingWarnings, readWarning } from '../controllers/warnings.controller.js';
import { readAvatar, saveAvatar, getAvatar } from '../controllers/avatar.controller.js';
import { getPublicProfile } from '../controllers/publicProfile.controller.js';
import { searchUsers } from '../controllers/userSearch.controller.js';
import {
  follow, listFollowers, listFollowing, unfollow, validateFollowTarget,
} from '../controllers/follows.controller.js';
import { Router } from 'express';
import { getMe, updateMe, getPreferences, replacePreferences } from '../controllers/users.controller.js';
import {
  listGoing, addFavorite, listActivity, listAttended, listFavorites, listUserFavorites, removeFavorite, updateFavoriteAlerts,
} from '../controllers/favorites.controller.js';
import { noStore, requireAdmin, requireAuth } from '../middlewares/auth.js';

const router = Router();
router.get('/:id/avatar/:version', noStore, getAvatar);
router.use(noStore, requireAuth);
router.get('/me', getMe);
router.delete('/me', createAuthLimiter({ limit: 5 }), deleteAccount);
router.get('/me/warnings', pendingWarnings);
router.put('/me/warnings/:id/read', readWarning);
router.post('/:id/warnings', requireAdmin, writesAccount(createWarning, true));
router.put('/me/avatar', readAvatar, saveAvatar);
router.patch('/me', updateMe);
router.route('/me/settings').get(getSettings).patch(patchSettings);
router.get('/me/preferences', getPreferences);
router.put('/me/preferences', replacePreferences);
router.route('/me/devices').put(writesAccount(registerDevice)).delete(unregisterDevice); // tokens FCM per a les notificacions push (#270)
router.route('/me/location').put(writesAccount(putLocation)).delete(deleteLocation); // esdeveniments propers (#401)

router.get('/me/calendar', calendar);
router.get('/me/going', listGoing);
router.get('/me/activity', listActivity);
router.get('/me/attended', listAttended);
router.get('/me/favorites', listFavorites);
router.post('/me/favorites', writesAccount(addFavorite));
router.patch('/me/favorites/:eventId', updateFavoriteAlerts);
router.delete('/me/favorites/:eventId', removeFavorite);

router.post('/:id/follow', validateFollowTarget, writesAccount(follow, true));
router.delete('/:id/follow', validateFollowTarget, unfollow);
router.get('/:id/followers', listFollowers);
router.get('/:id/following', listFollowing);
router.get('/:id/favorites', listUserFavorites); // preferits d'un altre usuari (#371)

// Abans de /:username perquè "search" no es prengui com un nom d'usuari.
router.get('/search', searchUsers);
router.get('/:username', getPublicProfile);

export default router;
