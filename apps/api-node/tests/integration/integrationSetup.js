import request from 'supertest';
import mongoose from 'mongoose';
import { initializeUserIndexes } from '../../src/config/userIndexes.js';
import { authRateLimitStore } from '../../src/middlewares/authRateLimit.js';
import { setUserRole } from '../../src/scripts/setUserRole.js';
import app from '../../src/app.js';

// Utilities shared by the integration tests with real API + real MongoDB. It is not a test: Jest only
// runs *.test.js, and each `test:*:integration` script picks its *.integration.js file.

export const PASSWORD = 'Contrasenya-test-42';
export const TERMS_VERSION = 'test-v1';
const JWT_SECRET = 'caliu-integration-test-only-secret-32-bytes';

// Explicit opt-in and restricted target: MONGO_URI is never reused and .env is never read.
export function requireTestMongoUri(database) {
  const uri = process.env.TEST_MONGO_URI;
  if (!uri) throw new Error('Cal TEST_MONGO_URI amb una instància MongoDB efímera de test');
  const destination = new URL(uri);
  if (destination.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(destination.hostname)
    || destination.pathname !== `/${database}` || destination.username || destination.password
    || destination.search) {
    throw new Error(`TEST_MONGO_URI ha d’apuntar a localhost/${database} sense credencials ni opcions`);
  }
  return uri;
}

/**
 * Registers the Jest hooks of an integration suite: test JWT, connection to the ephemeral database
 * `database`, user and `models` indexes, and empty collections before each test. `models` are
 * emptied through the model (`deleteMany`) and `collections` directly on the collection, without validating the schema.
 * At the end, it drops the database and restores the environment variables.
 */
export function useIntegrationDatabase(database, { models = [], collections = [] } = {}) {
  const uri = requireTestMongoUri(database);
  process.env.TERMS_VERSION = TERMS_VERSION; // sign-up requires accepting the current terms (#296)
  const env = { secret: process.env.JWT_SECRET, ttl: process.env.JWT_TTL_SECONDS };

  beforeAll(async () => {
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.JWT_TTL_SECONDS = '3600';
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
    await initializeUserIndexes();
    await Promise.all(models.map((model) => model.init()));
  }, 15000);
  beforeEach(async () => {
    authRateLimitStore.resetAll();
    await Promise.all([
      ...models.map((model) => model.deleteMany({})),
      ...collections.map((model) => model.collection.deleteMany({})),
    ]);
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    restoreEnv('JWT_SECRET', env.secret);
    restoreEnv('JWT_TTL_SECONDS', env.ttl);
  });
}

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

export const auth = (req, token) => req.auth(token, { type: 'bearer' });

// Registers a user through the API and returns their id, email and token.
export async function register(name, email = `${name.toLowerCase()}@example.cat`) {
  const res = await request(app).post('/auth/register')
    .send({ email, username: name, password: PASSWORD, acceptedTermsVersion: TERMS_VERSION });
  expect(res.status).toBe(201);
  return { id: res.body.user.id, email, token: res.body.token };
}

export async function registerAdmin(name, email) {
  const admin = await register(name, email);
  await setUserRole({ email: admin.email, role: 'admin' });
  return admin;
}
