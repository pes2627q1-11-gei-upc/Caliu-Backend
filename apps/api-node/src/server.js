import { seedAchievements } from './domain/achievementCatalog.js';
import Follow from './models/Follow.js';
import app from './app.js';
import { connectDB } from './config/db.js';
import { getAuthConfig } from './config/auth.js';
import Interaction from './models/Interaction.js';
import Session from './models/Session.js';
import SessioXatbot from './models/SessioXatbot.js';
import MissatgeXatbot from './models/MissatgeXatbot.js';
import XatEsdeveniment from './models/XatEsdeveniment.js';
import MissatgeEsdeveniment from './models/MissatgeEsdeveniment.js';
import { initializeUserIndexes } from './config/userIndexes.js';
import { initializeEventIndexes } from './config/eventIndexes.js';
import { initializeEventReminderIndexes } from './config/eventReminderIndexes.js';
import DeviceToken from './models/DeviceToken.js';
import { getFirebaseMessaging } from './integrations/firebase.js';
import { attachRealtimeServer } from './sockets/realtime.js';
import { scheduleDailyEventArchive } from './jobs/archiveEvents.js';
import { scheduleDailyEventChats } from './jobs/eventChats.js';
import { scheduleEventReminders } from './jobs/eventReminders.js';
import EventReminder from './models/EventReminder.js';
import ChatNotification from './models/ChatNotification.js';
import { NearbyDigest, NearbyEventNotice } from './models/NearbyNotification.js';
import { scheduleNearbyEvents } from './jobs/nearbyEvents.js';
import ShareLink from './models/ShareLink.js';

const PORT = process.env.PORT || 3000;

async function start() {
  getAuthConfig();
  await connectDB();
  await initializeUserIndexes();
  // Unique index on the official code: it is what prevents duplicates if two syncs overlap (#284).
  await initializeEventIndexes();
  await Interaction.createIndexes();
  await Follow.createIndexes();
  await seedAchievements();
  await Session.init();
  await SessioXatbot.init();
  await MissatgeXatbot.init();
  // The unique index on eventId must exist before creating any room.
  await XatEsdeveniment.init();
  await MissatgeEsdeveniment.init();
  // One reminder of each type per person and event (#404): migrates the previous records and index.
  await initializeEventReminderIndexes();
  await DeviceToken.init();
  await EventReminder.init();
  // The unique index prevents two simultaneous messages from sending two notifications for the same chat (#401).
  await ChatNotification.init();
  // The unique indexes guarantee a single nearby events notification per day and no repeated event (#401).
  await NearbyDigest.init();
  await NearbyEventNotice.init();
  // The unique index on the code must exist before creating any shared link (#341).
  await ShareLink.init();
  // Push notifications (#270): a malformed FIREBASE_SERVICE_ACCOUNT stops startup; if there is none, it only warns.
  if (!await getFirebaseMessaging()) console.warn('Firebase sense configurar: no s’enviaran notificacions push ni recordatoris «Hi aniré»');
  // Daily archiving of ended events (#285): now and every day at 04:30 UTC.
  scheduleDailyEventArchive();
  // Chat room of every non-ended event (#252): now and every day at 04:15 UTC.
  scheduleDailyEventChats();
  // Push reminder of «Hi aniré» events (#271): now and every 5 minutes (without Firebase, it does nothing).
  scheduleEventReminders();
  // New nearby events (#401): now and every hour, only from 10 to 21 h (without Firebase, it does nothing).
  scheduleNearbyEvents();
  const server = app.listen(PORT, () => console.log(`api-node escoltant al port ${PORT}`));
  // WebSocket (/ws) on the same port as the REST API (#262). POST /events/{id}/messages broadcasts messages through it
  // (#256).
  app.locals.realtime = attachRealtimeServer(server);
}

start().catch((err) => {
  // We do not print driver errors: they may contain URIs or credentials.
  console.error('Error en arrencar api-node:', err.name);
  process.exit(1);
});
