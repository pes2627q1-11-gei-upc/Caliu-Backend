import { noStore, requireAuth } from './middlewares/auth.js';
import { listAchievements } from './controllers/achievements.controller.js';
import { fileURLToPath } from 'node:url';
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import eventsRoutes from './routes/events.routes.js';
import authRoutes from './routes/auth.routes.js';
import usersRoutes from './routes/users.routes.js';
import chatRoutes from './routes/chat.routes.js';
import externalRoutes from './routes/external.routes.js';
import recommendationsRoutes from './routes/recommendations.routes.js';
import adminRoutes from './routes/admin.routes.js';
import shareLinksRoutes from './routes/shareLinks.routes.js';
import { getSharePage } from './controllers/shareLinks.controller.js';
import { checkPythonHealth } from './integrations/pythonService.js';
import { errorHandler, notFound } from './middlewares/errorHandler.js';
import { createCors } from './middlewares/cors.js';

// Aquí només es configura l'aplicació. NO s'obre cap port (vegeu server.js),
// així es pot testejar amb supertest.
const app = express();
app.disable('x-powered-by');
const openApiPath = fileURLToPath(new URL('../../../docs/openapi.yaml', import.meta.url));

// CORS abans de tot (inclòs /health): el preflight OPTIONS ha de respondre sense passar per auth.
app.use(createCors());

app.get('/.well-known/assetlinks.json', (_req, res) => {
  const sha256 = process.env.ANDROID_CERT_SHA256?.trim().toUpperCase();
  if (!sha256 || !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(sha256)) {
    return res.status(404).json([]);
  }
  return res.json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'com.example.caliu',
      sha256_cert_fingerprints: [sha256],
    },
  }]);
});
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'api-node' });
});

// Estat del xatbot per a la pantalla de perfil de l'app. Node fa la consulta a Python perquè
// la URL del servei Python no surti mai de Render.
app.get('/health/chatbot', noStore, async (_req, res) => {
  if (await checkPythonHealth()) {
    res.json({ status: 'ok', service: 'python-service' });
    return;
  }
  res.status(503).json({ status: 'unavailable', service: 'python-service', code: 'CHATBOT_UNAVAILABLE' });
});

app.get('/achievements', noStore, requireAuth, listAchievements);
app.get('/api-docs/openapi.yaml', (_req, res) => {
  res.type('application/yaml').sendFile(openApiPath);
});
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(null, {
  customSiteTitle: 'Caliu API',
  swaggerOptions: {
    url: '/api-docs/openapi.yaml',
    validatorUrl: null,
  },
}));

app.use('/events', eventsRoutes);
app.use('/auth', authRoutes);
app.use('/users', usersRoutes);
app.use('/chat', chatRoutes);
app.use('/recommendations', recommendationsRoutes);
app.use('/admin', adminRoutes); // moderació: només administradors (#321)
app.use('/share-links', shareLinksRoutes); // enllaços compartits d'esdeveniments (#341, #342)
app.get('/s/:code', getSharePage); // pàgina web pública d'un enllaç compartit (#344)
app.use('/ext/v1', externalRoutes); // API per a altres equips (clau X-API-Key)

// Sempre al final
app.use(notFound);
app.use(errorHandler);

export default app;
