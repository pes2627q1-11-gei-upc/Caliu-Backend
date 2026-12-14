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
  // Índex únic del codi oficial: és el que impedeix duplicats si dues sincronitzacions coincideixen (#284).
  await initializeEventIndexes();
  await Interaction.createIndexes();
  await Follow.createIndexes();
  await seedAchievements();
  await Session.init();
  await SessioXatbot.init();
  await MissatgeXatbot.init();
  // L'índex únic d'eventId ha d'existir abans de crear cap sala.
  await XatEsdeveniment.init();
  await MissatgeEsdeveniment.init();
  // Un recordatori de cada tipus per persona i acte (#404): migra els registres i l'índex anteriors.
  await initializeEventReminderIndexes();
  await DeviceToken.init();
  await EventReminder.init();
  // L'índex únic evita que dos missatges alhora enviïn dos avisos del mateix xat (#401).
  await ChatNotification.init();
  // Els índexs únics garanteixen un sol avís d'esdeveniments propers al dia i cap esdeveniment repetit (#401).
  await NearbyDigest.init();
  await NearbyEventNotice.init();
  // L'índex únic del codi ha d'existir abans de crear cap enllaç compartit (#341).
  await ShareLink.init();
  // Notificacions push (#270): un FIREBASE_SERVICE_ACCOUNT mal format atura l'arrencada; si no n'hi ha, només s'avisa.
  if (!await getFirebaseMessaging()) console.warn('Firebase sense configurar: no s’enviaran notificacions push ni recordatoris «Hi aniré»');
  // Arxivat diari dels esdeveniments acabats (#285): ara i cada dia a les 04:30 UTC.
  scheduleDailyEventArchive();
  // Sala de xat de cada esdeveniment no acabat (#252): ara i cada dia a les 04:15 UTC.
  scheduleDailyEventChats();
  // Recordatori push dels esdeveniments «Hi aniré» (#271): ara i cada 5 minuts (sense Firebase, no fa res).
  scheduleEventReminders();
  // Esdeveniments nous a prop (#401): ara i cada hora, només de 10 a 21 h (sense Firebase, no fa res).
  scheduleNearbyEvents();
  const server = app.listen(PORT, () => console.log(`api-node escoltant al port ${PORT}`));
  // WebSocket (/ws) al mateix port que l'API REST (#262). POST /events/{id}/messages hi difon els missatges (#256).
  app.locals.realtime = attachRealtimeServer(server);
}

start().catch((err) => {
  // No imprimim errors del driver: poden contenir URI o credencials.
  console.error('Error en arrencar api-node:', err.name);
  process.exit(1);
});
