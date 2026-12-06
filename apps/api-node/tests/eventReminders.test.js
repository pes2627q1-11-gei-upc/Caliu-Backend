import { jest } from '@jest/globals';
import Event from '../src/models/Event.js';
import EventReminder from '../src/models/EventReminder.js';
import Interaction from '../src/models/Interaction.js';
import User from '../src/models/User.js';
import { isReminderDue, reminderMessage, reminderSchedule } from '../src/domain/eventReminder.js';
import { textHash } from '../src/domain/eventTranslation.js';
import { REMINDER_INTERVAL_MS, scheduleEventReminders, sendDueReminders } from '../src/jobs/eventReminders.js';

// #271: recordatori push dels esdeveniments «Hi aniré». Models i FCM simulats, cap MongoDB.
// Les dates de l'agenda són en hora de Barcelona: la mitjanit local del 10/12 és el 9/12 a les 23:00 UTC.
const at = (iso) => new Date(iso);
const DEC_10_MIDNIGHT = '2026-12-09T23:00:00.000Z';

describe('#271 quan toca el recordatori', () => {
  it.each([
    ['amb hora a `hour` (hivern, UTC+1)', { startDate: DEC_10_MIDNIGHT, hour: 19 }, '2026-12-10T18:00:00.000Z'],
    ['amb hora a `hour` (estiu, UTC+2)', { startDate: '2026-07-09T22:00:00.000Z', hour: 19 }, '2026-07-10T17:00:00.000Z'],
    ['el dia del canvi d’hora', { startDate: '2026-03-28T23:00:00.000Z', hour: 10 }, '2026-03-29T08:00:00.000Z'],
    ['amb l’hora a `startDate`', { startDate: '2026-12-10T19:30:00.000Z', hour: 7 }, '2026-12-10T19:30:00.000Z'],
  ])('un acte %s comença a l’hora correcta i es recorda 1 h abans', (_name, event, startsAt) => {
    const schedule = reminderSchedule(event);
    expect(schedule.allDay).toBe(false);
    expect(schedule.startsAt.toISOString()).toBe(startsAt);
    expect(schedule.remindAt.getTime()).toBe(Date.parse(startsAt) - 60 * 60_000);
    expect(schedule.deadline.toISOString()).toBe(startsAt);
  });

  it.each([[null], [undefined], [24], [-1], [7.5]])('un acte sense hora vàlida (%s) és de dia sencer: es recorda a les 9:00', (hour) => {
    const schedule = reminderSchedule({ startDate: DEC_10_MIDNIGHT, hour });
    expect(schedule.allDay).toBe(true);
    expect(schedule.remindAt.toISOString()).toBe('2026-12-10T08:00:00.000Z');
    expect(schedule.deadline.toISOString()).toBe('2026-12-10T23:00:00.000Z');
  });

  it.each([
    ['2026-12-10T16:59:59.999Z', false], // encara no
    ['2026-12-10T17:00:00.000Z', true], // 1 h abans
    ['2026-12-10T17:55:00.000Z', true], // el servidor s'ha despertat tard, però encara no ha començat
    ['2026-12-10T18:00:00.000Z', false], // ja ha començat: no té sentit
  ])('un acte que comença a les 19:00 es recorda a %s: %s', (now, due) => {
    expect(isReminderDue({ startDate: DEC_10_MIDNIGHT, hour: 19 }, at(now))).toBe(due);
  });

  it('un acte de dia sencer es pot recordar fins que s’acaba el dia', () => {
    const event = { startDate: DEC_10_MIDNIGHT };
    expect(isReminderDue(event, at('2026-12-10T07:59:00.000Z'))).toBe(false);
    expect(isReminderDue(event, at('2026-12-10T20:00:00.000Z'))).toBe(true);
    expect(isReminderDue(event, at('2026-12-10T23:00:00.000Z'))).toBe(false);
  });
});

describe('#271 text del recordatori', () => {
  // Format real de les traduccions: { text, sourceHash } i només vàlides per al títol actual (#372).
  const cell = (text, of = 'Concert de Nadal') => ({ text, sourceHash: textHash(of) });
  const event = {
    title: 'Concert de Nadal', sourceLanguage: 'ca', startDate: DEC_10_MIDNIGHT, hour: 9,
    translations: { es: { title: cell('Concierto de Navidad') }, en: { title: cell('Christmas concert') } },
  };

  it.each([
    ['ca', 'Hi aniràs aviat', '«Concert de Nadal» comença a les 09:00.'],
    ['es', 'Irás pronto', '«Concierto de Navidad» empieza a las 09:00.'],
    ['en', 'Coming up soon', '“Christmas concert” starts at 09:00.'],
    ['fr', 'Hi aniràs aviat', '«Concert de Nadal» comença a les 09:00.'], // idioma desconegut: català
  ])('en %s, amb el títol traduït', (language, title, body) => {
    expect(reminderMessage(event, language)).toEqual({ title, body });
  });

  it('una traducció d’un títol anterior no es fa servir', () => {
    const stale = { ...event, translations: { en: { title: cell('Old concert', 'Concert antic') } } };
    expect(reminderMessage(stale, 'en').body).toBe('“Concert de Nadal” starts at 09:00.');
  });

  it('sense traducció fa servir el títol original; un acte sense hora «és avui»', () => {
    expect(reminderMessage({ title: 'Fira', startDate: DEC_10_MIDNIGHT }, 'en')).toEqual({ title: 'Coming up soon', body: '“Fira” is today.' });
    expect(reminderMessage({ title: 'Fira', startDate: DEC_10_MIDNIGHT }).body).toBe('«Fira» és avui.');
  });
});

describe('#271 tasca programada sendDueReminders', () => {
  const NOW = at('2026-12-10T17:10:00.000Z'); // 18:10 a Barcelona
  const ANNA = '64b7f0c2a1b2c3d4e5f60a01';
  const BEN = '64b7f0c2a1b2c3d4e5f60a02';
  const CARME = '64b7f0c2a1b2c3d4e5f60a03';
  const DANI = '64b7f0c2a1b2c3d4e5f60a04';
  const CONCERT = '6710f1c2a1b2c3d4e5f60a10'; // 19:00: toca ara
  const NIGHT = '6710f1c2a1b2c3d4e5f60a11'; // 22:00: encara no
  let events;
  let interactions;
  let users;
  let reminders;
  let send;
  const chain = (result) => ({ select: () => ({ lean: async () => result }) });

  beforeEach(() => {
    events = [
      { _id: CONCERT, title: 'Concert', startDate: at(DEC_10_MIDNIGHT), hour: 19 },
      { _id: NIGHT, title: 'Nit de jazz', startDate: at(DEC_10_MIDNIGHT), hour: 22 },
    ];
    interactions = [
      { userId: ANNA, eventId: CONCERT, type: 'going' },
      { userId: BEN, eventId: CONCERT, type: 'going' },
      { userId: CARME, eventId: CONCERT, type: 'going' },
      { userId: DANI, eventId: NIGHT, type: 'going' },
    ];
    users = {
      [ANNA]: { _id: ANNA, settings: { language: 'ca' } },
      [BEN]: { _id: BEN, settings: { language: 'en' } },
      [CARME]: { _id: CARME, settings: { language: 'ca', eventReminders: false } },
      [DANI]: { _id: DANI },
    };
    reminders = new Set();
    jest.spyOn(Event, 'find').mockImplementation(() => chain(events));
    jest.spyOn(Interaction, 'find').mockImplementation(({ eventId: { $in: ids }, type }) =>
      chain(interactions.filter((row) => row.type === type && ids.includes(String(row.eventId)))));
    // Com MongoDB: només exclou qui ha desactivat el recordatori si la consulta ho demana.
    jest.spyOn(User, 'find').mockImplementation(({ _id: { $in: ids }, ...filter }) => chain(ids.map((id) => users[id])
      .filter((user) => user && (filter['settings.eventReminders']?.$ne !== false || user.settings?.eventReminders !== false))));
    jest.spyOn(EventReminder, 'bulkWrite').mockImplementation(async (operations) => {
      const upsertedIds = {};
      operations.forEach(({ updateOne: { filter } }, index) => {
        const key = `${filter.userId}:${filter.eventId}`;
        if (!reminders.has(key)) { reminders.add(key); upsertedIds[index] = `r${index}`; }
      });
      return { upsertedIds };
    });
    send = jest.fn().mockResolvedValue({ sent: 1 });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('envia el recordatori a qui hi va, en el seu idioma, i no a qui l’ha desactivat', async () => {
    await expect(sendDueReminders(NOW, { send })).resolves.toEqual({ events: 1, reminders: 2, failed: 0 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith([ANNA], {
      title: 'Hi aniràs aviat', body: '«Concert» comença a les 19:00.', data: { type: 'event_reminder', eventId: CONCERT },
    });
    expect(send).toHaveBeenCalledWith([BEN], expect.objectContaining({ title: 'Coming up soon', body: '“Concert” starts at 19:00.' }));
    expect(send.mock.calls.flatMap(([ids]) => ids)).not.toContain(CARME);
  });

  it('busca només actes no arxivats a prop d’ara i amb «Hi aniré»', async () => {
    await sendDueReminders(NOW, { send });
    const [filter] = Event.find.mock.calls[0];
    expect(filter.archivedAt).toBeNull();
    expect(filter.startDate.$gt.toISOString()).toBe('2026-12-09T16:10:00.000Z');
    expect(filter.startDate.$lte.toISOString()).toBe('2026-12-10T18:10:00.000Z');
    expect(Interaction.find).toHaveBeenCalledWith({ eventId: { $in: [CONCERT] }, type: 'going' });
    expect(User.find.mock.calls[0][0]).toMatchObject({ 'settings.eventReminders': { $ne: false } });
  });

  it('cada persona el rep un sol cop encara que la tasca torni a passar', async () => {
    await sendDueReminders(NOW, { send });
    send.mockClear();
    await expect(sendDueReminders(new Date(NOW.getTime() + REMINDER_INTERVAL_MS), { send })).resolves.toMatchObject({ reminders: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it('qui marca «Hi aniré» tard encara el rep, si l’acte no ha començat', async () => {
    await sendDueReminders(NOW, { send });
    interactions.push({ userId: DANI, eventId: CONCERT, type: 'going' });
    send.mockClear();
    await sendDueReminders(new Date(NOW.getTime() + REMINDER_INTERVAL_MS), { send });
    expect(send).toHaveBeenCalledWith([DANI], expect.objectContaining({ title: 'Hi aniràs aviat' }));
  });

  it('no fa res si no hi ha cap acte per recordar', async () => {
    events = [events[1]];
    await expect(sendDueReminders(NOW, { send })).resolves.toEqual({ events: 0, reminders: 0, failed: 0 });
    expect(Interaction.find).not.toHaveBeenCalled();
    expect(EventReminder.bulkWrite).not.toHaveBeenCalled();
  });

  it('si ningú no el pot rebre, no reserva res', async () => {
    interactions = interactions.filter((row) => row.userId === CARME);
    await expect(sendDueReminders(NOW, { send })).resolves.toEqual({ events: 1, reminders: 0, failed: 0 });
    expect(EventReminder.bulkWrite).not.toHaveBeenCalled();
  });

  it('si un enviament falla, continua amb la resta i no el repeteix (ja estava reservat)', async () => {
    send.mockRejectedValueOnce(new Error('FCM no disponible'));
    await expect(sendDueReminders(NOW, { send })).resolves.toEqual({ events: 1, reminders: 2, failed: 1 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledWith('No s’ha pogut enviar un recordatori «Hi aniré»', 'Error');
    send.mockClear();
    await sendDueReminders(NOW, { send });
    expect(send).not.toHaveBeenCalled();
  });

  it('es programa ara i cada 5 minuts, només escriu al log quan hi ha hagut recordatoris i es pot aturar', async () => {
    jest.useFakeTimers();
    try {
      const run = jest.fn().mockResolvedValueOnce({ events: 0, reminders: 0, failed: 0 })
        .mockResolvedValue({ events: 1, reminders: 2, failed: 1 });
      const job = scheduleEventReminders({ run, clock: () => NOW });
      await job.firstRun;
      expect(run).toHaveBeenCalledWith(NOW);
      expect(console.log).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(REMINDER_INTERVAL_MS);
      expect(run).toHaveBeenCalledTimes(2);
      expect(console.log).toHaveBeenCalledWith('Recordatoris «Hi aniré»: 2 enviats de 1 esdeveniments, 1 enviaments fallits');
      job.stop();
      await jest.advanceTimersByTimeAsync(3 * REMINDER_INTERVAL_MS);
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('un error de MongoDB es registra sense detalls i la tasca continua', async () => {
    jest.useFakeTimers();
    try {
      const run = jest.fn().mockRejectedValueOnce(Object.assign(new Error('mongodb://user:pass@host'), { name: 'MongoNetworkError' }))
        .mockResolvedValue({ events: 0, reminders: 0, failed: 0 });
      const job = scheduleEventReminders({ run, clock: () => NOW });
      await job.firstRun;
      expect(console.error).toHaveBeenCalledWith('Error en enviar els recordatoris «Hi aniré»:', 'MongoNetworkError');
      await jest.advanceTimersByTimeAsync(REMINDER_INTERVAL_MS);
      expect(run).toHaveBeenCalledTimes(2);
      job.stop();
    } finally {
      jest.useRealTimers();
    }
  });
});
