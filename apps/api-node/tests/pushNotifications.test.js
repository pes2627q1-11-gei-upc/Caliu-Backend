import { jest } from '@jest/globals';
import User from '../src/models/User.js';
import DeviceToken from '../src/models/DeviceToken.js';
import { generateKeyPairSync } from 'node:crypto';
import {
  FirebaseConfigError, getFirebaseMessaging, parseServiceAccount, resetFirebaseMessaging,
} from '../src/integrations/firebase.js';
import { FCM_BATCH_SIZE, sendPush } from '../src/services/pushNotifications.js';

// #270: credencials de Firebase i enviament de notificacions push. FCM i MongoDB simulats: no s'envia res.
const ACCOUNT = { project_id: 'caliu-test', client_email: 'push@caliu-test.iam.gserviceaccount.com', private_key: 'clau-de-prova' };
const ALICE = '64b7f0c2a1b2c3d4e5f60901';
const BOB = '64b7f0c2a1b2c3d4e5f60902';

describe('#270 credencials de Firebase (FIREBASE_SERVICE_ACCOUNT)', () => {
  it('sense la variable, Firebase queda desactivat', () => {
    expect(parseServiceAccount(undefined)).toBeNull();
    expect(parseServiceAccount('   ')).toBeNull();
  });

  it('accepta el JSON del compte de servei tal qual o en base64', () => {
    expect(parseServiceAccount(JSON.stringify(ACCOUNT))).toEqual(ACCOUNT);
    expect(parseServiceAccount(Buffer.from(JSON.stringify(ACCOUNT)).toString('base64'))).toEqual(ACCOUNT);
  });

  it.each([
    ['un text que no és JSON', 'no-es-json'],
    ['un JSON sense la clau privada', JSON.stringify({ ...ACCOUNT, private_key: undefined })],
    ['un JSON que no és un objecte', 'null'],
  ])('rebutja %s amb un error de configuració sense mostrar-ne el contingut', (_name, raw) => {
    expect(() => parseServiceAccount(raw)).toThrow(FirebaseConfigError);
    try {
      parseServiceAccount(raw);
    } catch (err) {
      expect(err.message).not.toContain('clau-de-prova');
      expect(err.name).toBe('FirebaseConfigError');
    }
  });
});

describe('#270 client de Firebase Cloud Messaging', () => {
  const saved = process.env.FIREBASE_SERVICE_ACCOUNT;
  afterEach(() => {
    if (saved === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT;
    else process.env.FIREBASE_SERVICE_ACCOUNT = saved;
    resetFirebaseMessaging();
  });

  it('sense configuració retorna null i no carrega firebase-admin', async () => {
    delete process.env.FIREBASE_SERVICE_ACCOUNT;
    await expect(getFirebaseMessaging()).resolves.toBeNull();
  });

  it('amb un compte de servei vàlid crea el client un sol cop (sense connectar-se a Google)', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const key = privateKey.export({ type: 'pkcs8', format: 'pem' });
    process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ ...ACCOUNT, private_key: key });
    const client = await getFirebaseMessaging();
    expect(typeof client.sendEachForMulticast).toBe('function');
    await expect(getFirebaseMessaging()).resolves.toBe(client);
  });

  it('amb una configuració mal formada, falla (l’API no arrenca)', async () => {
    process.env.FIREBASE_SERVICE_ACCOUNT = 'no-es-json';
    await expect(getFirebaseMessaging()).rejects.toThrow(FirebaseConfigError);
  });
});

describe('#270 sendPush', () => {
  let devices;
  let messaging;
  const tokensOf = (...owners) => devices.filter((d) => owners.includes(d.userId)).map((d) => d.token);

  beforeEach(() => {
    jest.spyOn(User, 'distinct').mockImplementation(async (_field, filter) => filter._id.$in);
    devices = [
      { userId: ALICE, token: 'token-alice-mobil' },
      { userId: ALICE, token: 'token-alice-web' },
      { userId: BOB, token: 'token-bob' },
    ];
    jest.spyOn(DeviceToken, 'find').mockImplementation(({ userId: { $in: ids } }) => ({
      select: () => ({ lean: async () => devices.filter((d) => ids.includes(d.userId)) }),
    }));
    jest.spyOn(DeviceToken, 'deleteMany').mockImplementation(async ({ token: { $in: tokens } }) => {
      const before = devices.length;
      devices = devices.filter((d) => !tokens.includes(d.token));
      return { deletedCount: before - devices.length };
    });
    messaging = {
      sendEachForMulticast: jest.fn(async ({ tokens }) => ({
        successCount: tokens.length, failureCount: 0, responses: tokens.map(() => ({ success: true })),
      })),
    };
  });
  afterEach(() => jest.restoreAllMocks());

  it('envia la notificació a tots els dispositius dels usuaris indicats, amb les dades com a text', async () => {
    const result = await sendPush('eventReminders', [ALICE], { title: 'Recordatori', body: 'Comença d’aquí a 1 h', data: { eventId: 'e1', minutes: 60 } }, { messaging });
    expect(result).toEqual({ sent: 2, failed: 0, removed: 0 });
    expect(messaging.sendEachForMulticast).toHaveBeenCalledWith({
      notification: { title: 'Recordatori', body: 'Comença d’aquí a 1 h' },
      data: { eventId: 'e1', minutes: '60' },
      tokens: tokensOf(ALICE),
    });
  });

  it(`envia en lots de com a màxim ${FCM_BATCH_SIZE} tokens`, async () => {
    devices = Array.from({ length: 2 * FCM_BATCH_SIZE + 1 }, (_, i) => ({ userId: ALICE, token: `token-${i}` }));
    const result = await sendPush('eventReminders', [ALICE], { title: 't', body: 'b' }, { messaging });
    expect(messaging.sendEachForMulticast.mock.calls.map(([call]) => call.tokens.length)).toEqual([FCM_BATCH_SIZE, FCM_BATCH_SIZE, 1]);
    expect(result.sent).toBe(2 * FCM_BATCH_SIZE + 1);
  });

  it('esborra els tokens que FCM diu que ja no són vàlids i conserva la resta', async () => {
    messaging.sendEachForMulticast.mockResolvedValueOnce({
      successCount: 1,
      failureCount: 2,
      responses: [
        { success: false, error: { code: 'messaging/registration-token-not-registered' } },
        { success: false, error: { code: 'messaging/internal-error' } }, // temporal: es conserva
        { success: true },
      ],
    });
    const result = await sendPush('eventReminders', [ALICE, BOB], { title: 't', body: 'b' }, { messaging });
    expect(result).toEqual({ sent: 1, failed: 2, removed: 1 });
    expect(devices.map((d) => d.token)).toEqual(['token-alice-web', 'token-bob']);
  });

  it.each([
    ['Firebase no està configurat', [ALICE], { messaging: null }],
    ['no hi ha cap destinatari', [], undefined],
    ['els destinataris no tenen cap dispositiu', ['64b7f0c2a1b2c3d4e5f60999'], undefined],
  ])('no envia res si %s', async (_name, users, options) => {
    await expect(sendPush('eventReminders', users, { title: 't', body: 'b' }, options ?? { messaging })).resolves.toEqual({ skipped: true });
    expect(messaging.sendEachForMulticast).not.toHaveBeenCalled();
  });

  it.each(['nearbyEvents', 'chatMessages', 'eventReminders'])('comprova %s just abans de seleccionar els tokens', async (category) => {
    User.distinct.mockResolvedValue([BOB]);
    await sendPush(category, [ALICE, BOB], { title: 't', body: 'b' }, { messaging });
    expect(User.distinct).toHaveBeenCalledWith('_id', { _id: { $in: [ALICE, BOB] }, ['settings.' + category]: { $ne: false } });
    expect(messaging.sendEachForMulticast).toHaveBeenCalledWith(expect.objectContaining({ tokens: tokensOf(BOB) }));
  });

  it('omet el transport quan tots els destinataris han silenciat la categoria', async () => {
    User.distinct.mockResolvedValue([]);
    await expect(sendPush('chatMessages', [ALICE], { title: 't', body: 'b' }, { messaging })).resolves.toEqual({ skipped: true });
    expect(DeviceToken.find).not.toHaveBeenCalled();
    expect(messaging.sendEachForMulticast).not.toHaveBeenCalled();
  });

  it('un error de FCM es propaga a qui envia (la tasca que crida decideix què fer-ne)', async () => {
    messaging.sendEachForMulticast.mockRejectedValueOnce(new Error('FCM no disponible'));
    await expect(sendPush('eventReminders', [BOB], { title: 't', body: 'b' }, { messaging })).rejects.toThrow('FCM no disponible');
  });
});
