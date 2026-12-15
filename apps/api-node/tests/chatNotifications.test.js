import { jest } from '@jest/globals';
import {
  CHAT_NOTIFICATION_COOLDOWN_MS, CHAT_SNIPPET_LENGTH, chatNotificationMessage, chatSnippet,
} from '../src/domain/chatNotification.js';
import { textHash } from '../src/domain/eventTranslation.js';
import ChatNotification from '../src/models/ChatNotification.js';
import Event from '../src/models/Event.js';
import Interaction from '../src/models/Interaction.js';
import User from '../src/models/User.js';
import { notifyChatMessage, queueChatNotification } from '../src/services/chatNotifications.js';

// #401: push notification of chat messages. Pure logic and service with mocked models; the end-to-end test with
// real MongoDB is in tests/integration/chatNotifications.integration.js.
const ANNA = '64b7f0c2a1b2c3d4e5f60901';
const BERNAT = '64b7f0c2a1b2c3d4e5f60902';
const CARLA = '64b7f0c2a1b2c3d4e5f60903';
const DANI = '64b7f0c2a1b2c3d4e5f60904';
const EVENT = '6710f1c2a1b2c3d4e5f60918';
const NOW = new Date('2026-12-14T18:00:00Z');
const message = { eventId: EVENT, sender: { id: ANNA, username: 'anna' }, text: 'Ens veiem a l’entrada?' };

describe('#401 text de l’avís', () => {
  it('chatSnippet deixa el text en una línia i el talla per caràcters amb «…»', () => {
    expect(chatSnippet('  Hola\n\nquè   tal?  ')).toBe('Hola què tal?');
    const exact = 'a'.repeat(CHAT_SNIPPET_LENGTH);
    expect(chatSnippet(exact)).toBe(exact);
    expect(chatSnippet(`${'b'.repeat(CHAT_SNIPPET_LENGTH - 1)} més`)).toBe(`${'b'.repeat(CHAT_SNIPPET_LENGTH - 1)}…`);
    // An emoji counts as one character: it is not split.
    expect(chatSnippet('😀'.repeat(CHAT_SNIPPET_LENGTH + 5))).toBe(`${'😀'.repeat(CHAT_SNIPPET_LENGTH)}…`);
  });

  it('el títol és el de l’esdeveniment, traduït si la traducció és vigent', () => {
    const event = {
      title: 'Concert', sourceLanguage: 'ca',
      translations: { es: { title: { text: 'Concierto', sourceHash: textHash('Concert') } }, en: { title: { text: 'Old', sourceHash: 'x' } } },
    };
    expect(chatNotificationMessage(event, message.sender, 'Hola', 'es')).toEqual({ title: 'Concierto', body: 'anna: Hola' });
    expect(chatNotificationMessage(event, message.sender, 'Hola', 'en').title).toBe('Concert');
    expect(chatNotificationMessage(event, message.sender, 'Hola').title).toBe('Concert');
  });

  it('sense esdeveniment ni nom d’usuari, fa servir textos genèrics en l’idioma (ca si no és conegut)', () => {
    expect(chatNotificationMessage(null, { id: ANNA, username: null }, 'Hola', 'en')).toEqual({ title: 'Event chat', body: 'Someone: Hola' });
    expect(chatNotificationMessage(null, { id: ANNA }, 'Hola', 'es')).toEqual({ title: 'Chat del evento', body: 'Alguien: Hola' });
    expect(chatNotificationMessage({ title: '' }, { id: ANNA }, 'Hola', 'fr')).toEqual({ title: 'Xat de l’esdeveniment', body: 'Algú: Hola' });
  });

  it('l’interval sense avisos repetits és de 5 minuts', () => {
    expect(CHAT_NOTIFICATION_COOLDOWN_MS).toBe(5 * 60 * 1000);
  });
});

describe('#401 notifyChatMessage', () => {
  let members;
  let users;
  let recent;
  let send;
  const lean = (value) => ({ select: () => ({ lean: async () => value }) });
  const run = (options = {}) => notifyChatMessage(EVENT, message, { now: NOW, send, pushEnabled: async () => true, ...options });

  beforeEach(() => {
    members = [ANNA, BERNAT, CARLA];
    users = {
      [ANNA]: { _id: ANNA }, [BERNAT]: { _id: BERNAT, settings: { language: 'es' } }, [CARLA]: { _id: CARLA }, [DANI]: { _id: DANI },
    };
    recent = new Set();
    send = jest.fn(async (ids) => ({ sent: ids.length, failed: 0, removed: 0 }));
    jest.spyOn(Interaction, 'distinct').mockImplementation(async () => members);
    // Like MongoDB: only the requested users and without chatMessages disabled.
    jest.spyOn(User, 'find').mockImplementation(({ _id: { $in: ids }, ...filter }) => lean(ids.map((id) => users[id])
      .filter((user) => user && (filter['settings.chatMessages']?.$ne !== false || user.settings?.chatMessages !== false))));
    // Like the unique index: a recent notification makes the upsert fail with E11000.
    jest.spyOn(ChatNotification, 'updateOne').mockImplementation(async ({ userId }) => {
      if (recent.has(userId)) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      recent.add(userId);
      return { upsertedCount: 1 };
    });
    jest.spyOn(Event, 'findById').mockImplementation(() => lean({ _id: EVENT, title: 'Concert' }));
  });
  afterEach(() => jest.restoreAllMocks());

  it('sense Firebase configurat no consulta res', async () => {
    await expect(notifyChatMessage(EVENT, message, { send, pushEnabled: async () => false }))
      .resolves.toEqual({ recipients: 0, sent: 0, failed: 0, skipped: 0, disabled: true });
    expect(Interaction.distinct).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('avisa els altres membres, no l’autor, un enviament per idioma i amb les dades per obrir el xat', async () => {
    await expect(run()).resolves.toEqual({ recipients: 2, sent: 2, failed: 0, skipped: 0 });
    expect(Interaction.distinct).toHaveBeenCalledWith('userId', { eventId: EVENT, type: { $in: ['going', 'attended'] } });
    const data = { type: 'event_chat', eventId: EVENT };
    expect(send).toHaveBeenCalledWith([BERNAT], { title: 'Concert', body: 'anna: Ens veiem a l’entrada?', data });
    expect(send).toHaveBeenCalledWith([CARLA], { title: 'Concert', body: 'anna: Ens veiem a l’entrada?', data });
    expect(ChatNotification.updateOne).toHaveBeenCalledWith(
      { userId: CARLA, eventId: EVENT, sentAt: { $lte: new Date(NOW.getTime() - CHAT_NOTIFICATION_COOLDOWN_MS) } },
      { $set: { sentAt: NOW } },
      { upsert: true },
    );
  });

  it('no avisa qui té chatMessages desactivat', async () => {
    users[BERNAT].settings.chatMessages = false;
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith([CARLA], expect.anything());
  });

  it('no repeteix l’avís a qui n’ha rebut un de recent del mateix xat', async () => {
    await run();
    send.mockClear();
    await expect(run()).resolves.toMatchObject({ recipients: 0 });
    expect(send).not.toHaveBeenCalled();
    // A new person in the room does get it.
    members.push(DANI);
    await run();
    expect(send).toHaveBeenCalledWith([DANI], expect.anything());
  });

  it('si l’autor és l’únic membre, o ningú vol avisos, no envia res', async () => {
    members = [ANNA];
    await expect(run()).resolves.toEqual({ recipients: 0, sent: 0, failed: 0, skipped: 0 });
    members = [ANNA, BERNAT];
    users[BERNAT].settings.chatMessages = false;
    await expect(run()).resolves.toEqual({ recipients: 0, sent: 0, failed: 0, skipped: 0 });
    expect(ChatNotification.updateOne).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('compta com a omesos els que no tenen dispositiu, i els rebutjos de FCM', async () => {
    send.mockImplementation(async (ids) => (ids.includes(BERNAT) ? { skipped: true } : { sent: 2, failed: 1 }));
    await expect(run()).resolves.toEqual({ recipients: 2, sent: 2, failed: 1, skipped: 1 });
  });

  it('un error no llança: es registra només el tipus', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    ChatNotification.updateOne.mockRejectedValueOnce(Object.assign(new Error('mongodb://user:secret@host'), { name: 'MongoServerError' }));
    await expect(run()).resolves.toMatchObject({ error: true });
    expect(log).toHaveBeenCalledWith('No s’ha pogut avisar d’un missatge del xat', 'MongoServerError');
    expect(send).not.toHaveBeenCalled();
  });

  it('per defecte envia amb la categoria chatMessages (sense Firebase, els compta com a omesos)', async () => {
    await expect(run({ send: undefined })).resolves.toEqual({ recipients: 2, sent: 0, failed: 0, skipped: 2 });
  });

  it('sense opcions, comprova si Firebase està configurat (als tests no ho està)', async () => {
    await expect(notifyChatMessage(EVENT, message)).resolves.toMatchObject({ disabled: true });
  });

  it('queueChatNotification l’envia sense esperar-lo i no llança', async () => {
    expect(queueChatNotification(EVENT, message)).toBeUndefined();
    await new Promise((resolve) => setImmediate(resolve));
    expect(Interaction.distinct).not.toHaveBeenCalled(); // without Firebase configured, it does nothing
  });
});
