import { exclusiveDeletion } from '../src/services/accountWrites.js';
import { jest } from '@jest/globals';
import Event from '../src/models/Event.js';
import EventReminder from '../src/models/EventReminder.js';
import Interaction from '../src/models/Interaction.js';
import User from '../src/models/User.js';
import {
  dayBeforeSchedule, dueReminderKinds, isReminderDue, reminderMessage, reminderSchedule, scheduleStartTime,
} from '../src/domain/eventReminder.js';
import { textHash } from '../src/domain/eventTranslation.js';
import {
  REMINDER_INTERVAL_MS, describeReminders, scheduleEventReminders, sendDueReminders,
} from '../src/jobs/eventReminders.js';
import { loadTrigger } from './atlasLoader.js';

// #271: recordatori push dels esdeveniments «Hi aniré». Models i FCM simulats, cap MongoDB.
// Les dates de l'agenda són en hora de Barcelona: la mitjanit local del 10/12 és el 9/12 a les 23:00 UTC.
const at = (iso) => new Date(iso);
const DEC_10_MIDNIGHT = '2026-12-09T23:00:00.000Z';

describe('#271 hora d’inici a partir de l’horari desat', () => {
  it.each([
    ['A les 21.30 h', { hour: 21, minute: 30 }],
    ['21:30 h', { hour: 21, minute: 30 }],
    ['A partir de les 18 h', { hour: 18, minute: 0 }],
    ['a l’1 h', { hour: 1, minute: 0 }],
    ['20 h Durada: 1 hora', { hour: 20, minute: 0 }],
  ])('«%s» comença a les %o', (schedule, time) => {
    expect(scheduleStartTime(schedule)).toEqual(time);
  });

  it.each([['De 10 a 14 h'], ['Matí i tarda'], ['25 h'], ['21.75 h'], [''], [undefined], [null]])(
    '«%s» no és una hora d’inici', (schedule) => {
      expect(scheduleStartTime(schedule)).toBeNull();
    },
  );
});

describe('#271 quan toca el recordatori', () => {
  it.each([
    ['amb hora a l’horari (hivern, UTC+1)', { startDate: DEC_10_MIDNIGHT, schedule: 'A les 19 h' }, '2026-12-10T18:00:00.000Z'],
    ['amb hora i minuts a l’horari', { startDate: DEC_10_MIDNIGHT, schedule: 'A les 21.30 h' }, '2026-12-10T20:30:00.000Z'],
    ['amb hora a l’horari (estiu, UTC+2)', { startDate: '2026-07-09T22:00:00.000Z', schedule: '19 h' }, '2026-07-10T17:00:00.000Z'],
    ['el dia del canvi d’hora', { startDate: '2026-03-28T23:00:00.000Z', schedule: 'A les 10 h' }, '2026-03-29T08:00:00.000Z'],
    ['amb l’hora a `startDate`', { startDate: '2026-12-10T19:30:00.000Z', schedule: 'A les 7 h' }, '2026-12-10T19:30:00.000Z'],
  ])('un acte %s comença a l’hora correcta i es recorda 1 h abans', (_name, event, startsAt) => {
    const schedule = reminderSchedule(event);
    expect(schedule.allDay).toBe(false);
    expect(schedule.startsAt.toISOString()).toBe(startsAt);
    expect(schedule.remindAt.getTime()).toBe(Date.parse(startsAt) - 60 * 60_000);
    expect(schedule.deadline.toISOString()).toBe(startsAt);
  });

  it.each([
    ['sense horari (documents antics)', {}],
    ['amb un horari d’obertura', { schedule: 'De 10 a 14 h' }],
    ['amb l’horari buit', { schedule: '' }],
  ])('un acte %s és de dia sencer: es recorda a les 9:00', (_name, extra) => {
    const schedule = reminderSchedule({ startDate: DEC_10_MIDNIGHT, ...extra });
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
    expect(isReminderDue({ startDate: DEC_10_MIDNIGHT, schedule: 'A les 19 h' }, at(now))).toBe(due);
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
    title: 'Concert de Nadal', sourceLanguage: 'ca', startDate: DEC_10_MIDNIGHT, schedule: 'A les 9.05 h',
    translations: { es: { title: cell('Concierto de Navidad') }, en: { title: cell('Christmas concert') } },
  };

  it.each([
    ['ca', 'Hi aniràs aviat', '«Concert de Nadal» comença a les 09:05.'],
    ['es', 'Irás pronto', '«Concierto de Navidad» empieza a las 09:05.'],
    ['en', 'Coming up soon', '“Christmas concert” starts at 09:05.'],
    ['fr', 'Hi aniràs aviat', '«Concert de Nadal» comença a les 09:05.'], // idioma desconegut: català
  ])('en %s, amb el títol traduït i l’hora amb minuts', (language, title, body) => {
    expect(reminderMessage(event, language)).toEqual({ title, body });
  });

  it('una traducció d’un títol anterior no es fa servir', () => {
    const stale = { ...event, translations: { en: { title: cell('Old concert', 'Concert antic') } } };
    expect(reminderMessage(stale, 'en').body).toBe('“Concert de Nadal” starts at 09:05.');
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
  const run = (now, options = {}) => sendDueReminders(now, { send, pushEnabled: async () => true, ...options });
  const counts = (values) => ({ events: 0, reserved: 0, delivered: 0, rejected: 0, skipped: 0, errors: 0, ...values });

  beforeEach(() => {
    events = [
      { _id: CONCERT, title: 'Concert', startDate: at(DEC_10_MIDNIGHT), schedule: 'A les 19 h' },
      { _id: NIGHT, title: 'Nit de jazz', startDate: at(DEC_10_MIDNIGHT), schedule: 'A les 22 h' },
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
    jest.spyOn(Interaction, 'find').mockImplementation(({ eventId: { $in: ids }, type, notificacionsActives }) =>
      chain(interactions.filter((row) => row.type === type && ids.includes(String(row.eventId))
        && (notificacionsActives === undefined || row.notificacionsActives === notificacionsActives))));
    // Com MongoDB: només exclou qui ha desactivat el recordatori si la consulta ho demana.
    jest.spyOn(User, 'find').mockImplementation(({ _id: { $in: ids }, ...filter }) => chain(ids.map((id) => users[id])
      .filter((user) => user && (filter['settings.eventReminders']?.$ne !== false || user.settings?.eventReminders !== false))));
    jest.spyOn(EventReminder, 'bulkWrite').mockImplementation(async (operations) => {
      const upsertedIds = {};
      operations.forEach(({ updateOne: { filter } }, index) => {
        // Com l'índex únic (userId, eventId, kind): els recordatoris del mateix dia, sense sufix.
        const key = `${filter.userId}:${filter.eventId}${filter.kind === 'same_day' ? '' : `:${filter.kind}`}`;
        if (!reminders.has(key)) { reminders.add(key); upsertedIds[index] = `r${index}`; }
      });
      return { upsertedIds };
    });
    send = jest.fn().mockResolvedValue({ sent: 1, failed: 0, removed: 0 });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('skips only the muted pair and allows reactivation before the deadline', async () => {
    const favorite = { userId: ANNA, eventId: CONCERT, type: 'favorite', notificacionsActives: false };
    interactions.push(favorite,
      { userId: BEN, eventId: NIGHT, type: 'favorite', notificacionsActives: false },
      { userId: BEN, eventId: CONCERT, type: 'favorite', notificacionsActives: true },
    );
    await run(NOW);
    expect([...reminders]).toEqual([`${BEN}:${CONCERT}`]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith([BEN], expect.anything());
    favorite.notificacionsActives = true;
    await run(NOW);
    expect(send).toHaveBeenLastCalledWith([ANNA], expect.anything());
  });

  it('envia el recordatori a qui hi va, en el seu idioma, i no a qui l’ha desactivat', async () => {
    await expect(run(NOW)).resolves.toEqual(counts({ events: 1, reserved: 2, delivered: 2 }));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith([ANNA], {
      title: 'Hi aniràs aviat', body: '«Concert» comença a les 19:00.', data: { type: 'event_reminder', eventId: CONCERT },
    });
    expect(send).toHaveBeenCalledWith([BEN], expect.objectContaining({ title: 'Coming up soon', body: '“Concert” starts at 19:00.' }));
    expect(send.mock.calls.flatMap(([ids]) => ids)).not.toContain(CARME);
  });

  it('espera una reserva en curs abans de netejar els recordatoris del compte', async () => {
    const departing = '64b7f0c2a1b2c3d4e5f60a05';
    users[departing] = { _id: departing };
    interactions.push({ userId: departing, eventId: CONCERT, type: 'going' });
    const reserve = EventReminder.bulkWrite.getMockImplementation();
    let started;
    let resume;
    const writing = new Promise((resolve) => { started = resolve; });
    const paused = new Promise((resolve) => { resume = resolve; });
    EventReminder.bulkWrite.mockImplementationOnce(async (operations) => {
      started();
      await paused;
      return reserve(operations);
    });

    const job = run(NOW);
    await writing;
    const clean = jest.fn(() => reminders.delete(`${departing}:${CONCERT}`));
    const deletion = exclusiveDeletion(departing, clean);
    expect(clean).not.toHaveBeenCalled();
    resume();
    await Promise.all([job, deletion]);

    expect(clean).toHaveBeenCalledTimes(1);
    expect(reminders.has(`${departing}:${CONCERT}`)).toBe(false);
    expect(reminders.has(`${ANNA}:${CONCERT}`)).toBe(true);
  });

  it('omet un compte eliminat després de seleccionar-lo i reserva els altres', async () => {
    const departing = '64b7f0c2a1b2c3d4e5f60a06';
    interactions.push({ userId: departing, eventId: CONCERT, type: 'going' });
    User.find.mockReturnValueOnce({ select: () => ({ lean: async () => {
      await exclusiveDeletion(departing, () => {});
      return [users[ANNA], { _id: departing }];
    } }) });

    await expect(run(NOW)).resolves.toMatchObject({ reserved: 1 });
    expect([...reminders]).toEqual([`${ANNA}:${CONCERT}`]);
  });

  it('busca només actes no arxivats a prop d’ara i amb «Hi aniré», amb l’horari per saber-ne l’hora', async () => {
    await run(NOW);
    const [filter] = Event.find.mock.calls[0];
    expect(filter.archivedAt).toBeNull();
    expect(filter.startDate.$gt.toISOString()).toBe('2026-12-09T16:10:00.000Z');
    // Fins a 31 h després: el recordatori del dia abans (#404) surt des de les 18:00 de la vigília.
    expect(filter.startDate.$lte.toISOString()).toBe('2026-12-12T00:10:00.000Z');
    expect(Interaction.find).toHaveBeenCalledWith({ eventId: { $in: [CONCERT] }, type: 'going' });
    expect(User.find.mock.calls[0][0]).toMatchObject({ 'settings.eventReminders': { $ne: false } });
  });

  it('distingeix dispositius lliurats i rebutjats, persones sense dispositiu i errors d’enviament', async () => {
    users[DANI] = { _id: DANI, settings: { language: 'es' } };
    interactions.push({ userId: DANI, eventId: CONCERT, type: 'going' });
    send.mockImplementation(async (ids) => {
      if (ids.includes(ANNA)) return { sent: 1, failed: 2, removed: 2 }; // l'Anna té 3 dispositius, 2 caducats
      if (ids.includes(BEN)) return { skipped: true }; // el Ben no té cap dispositiu
      throw new Error('FCM no disponible'); // el grup en castellà (la Dani) falla
    });
    const result = await run(NOW);
    expect(result).toEqual(counts({ events: 1, reserved: 3, delivered: 1, rejected: 2, skipped: 1, errors: 1 }));
    expect(describeReminders(result)).toBe('Recordatoris «Hi aniré» — persones: 3, esdeveniments: 1, '
      + 'dispositius lliurats a FCM: 1, dispositius rebutjats: 2, persones sense dispositiu o amb recordatoris desactivats: 1, persones amb error d\'enviament: 1');
  });

  it('no escriu al log si no s’ha reservat res (p. ex. un acte de dia sencer ja recordat)', () => {
    expect(describeReminders(counts({ events: 1 }))).toBeNull();
    expect(describeReminders(counts({ disabled: true }))).toBeNull();
  });

  it('sense Firebase configurat no reserva res (una còpia local sobre Atlas no es queda els recordatoris)', async () => {
    await expect(run(NOW, { pushEnabled: async () => false })).resolves.toEqual(counts({ disabled: true }));
    expect(Event.find).not.toHaveBeenCalled();
    expect(EventReminder.bulkWrite).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('cada persona el rep un sol cop encara que la tasca torni a passar', async () => {
    await run(NOW);
    send.mockClear();
    await expect(run(new Date(NOW.getTime() + REMINDER_INTERVAL_MS))).resolves.toMatchObject({ reserved: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it('qui marca «Hi aniré» tard encara el rep, si l’acte no ha començat', async () => {
    await run(NOW);
    interactions.push({ userId: DANI, eventId: CONCERT, type: 'going' });
    send.mockClear();
    await run(new Date(NOW.getTime() + REMINDER_INTERVAL_MS));
    expect(send).toHaveBeenCalledWith([DANI], expect.objectContaining({ title: 'Hi aniràs aviat' }));
  });

  it('no fa res si no hi ha cap acte per recordar', async () => {
    events = [events[1]];
    await expect(run(NOW)).resolves.toEqual(counts({}));
    expect(Interaction.find).not.toHaveBeenCalled();
    expect(EventReminder.bulkWrite).not.toHaveBeenCalled();
  });

  it('si ningú no el pot rebre, no reserva res', async () => {
    interactions = interactions.filter((row) => row.userId === CARME);
    await expect(run(NOW)).resolves.toEqual(counts({ events: 1 }));
    expect(EventReminder.bulkWrite).not.toHaveBeenCalled();
  });

  it('si un enviament falla, continua amb la resta i no el repeteix (ja estava reservat)', async () => {
    send.mockRejectedValueOnce(new Error('FCM no disponible'));
    await expect(run(NOW)).resolves.toEqual(counts({ events: 1, reserved: 2, delivered: 1, errors: 1 }));
    expect(send).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledWith('No s’ha pogut enviar un recordatori «Hi aniré»', 'Error');
    send.mockClear();
    await run(NOW);
    expect(send).not.toHaveBeenCalled();
  });

  // La revisió de la PR: la ingesta no desa l'hora a part, només el text `schedule`. Es parteix d'una fila de la
  // font de dades obertes, es passa pel normalitzador del trigger d'Atlas i es comprova el recordatori.
  describe('de la font de dades a la notificació', () => {
    const trigger = loadTrigger(undefined);
    const ROW = {
      codi: 'R1', denominaci: 'Concert de jazz', latitud: '41.38', longitud: '2.17',
      data_inici: '2026-12-10T00:00:00.000', horari: 'A les 21.30 h',
    };
    const JAZZ = '6710f1c2a1b2c3d4e5f60a20';

    beforeEach(() => {
      const { doc } = trigger.normalizeItem(ROW);
      expect(doc.startDate.toISOString()).toBe(DEC_10_MIDNIGHT); // mitjanit a Barcelona
      expect(doc.schedule).toBe('A les 21.30 h');
      expect(doc).not.toHaveProperty('hour'); // la ingesta no desa l'hora a part
      events = [{ _id: JAZZ, ...doc }];
      interactions = [{ userId: ANNA, eventId: JAZZ, type: 'going' }];
    });

    it('a les 20:29 encara no, a les 20:30 sí, amb l’hora «21:30»', async () => {
      await expect(run(at('2026-12-10T19:29:00.000Z'))).resolves.toMatchObject({ events: 0 });
      expect(send).not.toHaveBeenCalled();
      await expect(run(at('2026-12-10T19:30:00.000Z'))).resolves.toMatchObject({ events: 1, reserved: 1 });
      expect(send).toHaveBeenCalledWith([ANNA], expect.objectContaining({ body: '«Concert de jazz» comença a les 21:30.' }));
    });

    it('quan ja ha començat (21:30) ja no s’envia a ningú', async () => {
      interactions.push({ userId: BEN, eventId: JAZZ, type: 'going' });
      await expect(run(at('2026-12-10T20:30:00.000Z'))).resolves.toMatchObject({ events: 0 });
      expect(send).not.toHaveBeenCalled();
    });
  });

  it('es programa ara i cada 5 minuts, només escriu al log quan hi ha hagut recordatoris i es pot aturar', async () => {
    jest.useFakeTimers();
    try {
      const job = scheduleEventReminders({
        run: jest.fn().mockResolvedValueOnce(counts({ disabled: true })).mockResolvedValue(counts({ events: 1, reserved: 2, delivered: 2 })),
        clock: () => NOW,
      });
      await job.firstRun;
      expect(console.log).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(REMINDER_INTERVAL_MS);
      expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/^Recordatoris «Hi aniré» — persones: 2, esdeveniments: 1, /));
      job.stop();
      console.log.mockClear();
      await jest.advanceTimersByTimeAsync(3 * REMINDER_INTERVAL_MS);
      expect(console.log).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('un error de MongoDB es registra sense detalls i la tasca continua', async () => {
    jest.useFakeTimers();
    try {
      const failing = jest.fn().mockRejectedValueOnce(Object.assign(new Error('mongodb://user:pass@host'), { name: 'MongoNetworkError' }))
        .mockResolvedValue(counts({}));
      const job = scheduleEventReminders({ run: failing, clock: () => NOW });
      await job.firstRun;
      expect(console.error).toHaveBeenCalledWith('Error en enviar els recordatoris «Hi aniré»:', 'MongoNetworkError');
      await jest.advanceTimersByTimeAsync(REMINDER_INTERVAL_MS);
      expect(failing).toHaveBeenCalledTimes(2);
      job.stop();
    } finally {
      jest.useRealTimers();
    }
  });
});

// #404: segon recordatori, el dia abans a les 18:00 (hora de Barcelona).
describe('#404 recordatori del dia abans', () => {
  const event = (extra = {}) => ({ title: 'Concert', startDate: at(DEC_10_MIDNIGHT), schedule: 'A les 19 h', ...extra });

  it.each([
    ['amb hora (hivern, UTC+1)', event(), '2026-12-09T17:00:00.000Z', '2026-12-09T23:00:00.000Z'],
    ['de dia sencer', event({ schedule: '' }), '2026-12-09T17:00:00.000Z', '2026-12-09T23:00:00.000Z'],
    ['amb l’hora a `startDate`', event({ startDate: at('2026-12-10T19:30:00.000Z') }), '2026-12-09T17:00:00.000Z', '2026-12-09T23:00:00.000Z'],
    ['a l’estiu (UTC+2)', event({ startDate: at('2026-07-09T22:00:00.000Z') }), '2026-07-09T16:00:00.000Z', '2026-07-09T22:00:00.000Z'],
    ['l’1 de gener (canvi de mes i d’any)', event({ startDate: at('2026-12-31T23:00:00.000Z') }), '2026-12-31T17:00:00.000Z', '2026-12-31T23:00:00.000Z'],
    ['el dia del canvi d’hora', event({ startDate: at('2026-03-28T23:00:00.000Z') }), '2026-03-28T17:00:00.000Z', '2026-03-28T23:00:00.000Z'],
  ])('un acte %s es recorda a les 18:00 de la vigília fins a la mitjanit', (_name, evt, remindAt, deadline) => {
    const schedule = dayBeforeSchedule(evt);
    expect(schedule.remindAt.toISOString()).toBe(remindAt);
    expect(schedule.deadline.toISOString()).toBe(deadline);
  });

  it.each([
    ['2026-12-09T16:59:59.999Z', []], // vigília, abans de les 18:00
    ['2026-12-09T17:00:00.000Z', ['day_before']], // vigília, 18:00
    ['2026-12-09T22:59:00.000Z', ['day_before']], // vigília, 23:59
    ['2026-12-09T23:00:00.000Z', []], // mitjanit: ja és el dia de l'acte
    ['2026-12-10T17:00:00.000Z', ['same_day']], // 1 h abans
  ])('a %s toquen %j', (now, kinds) => {
    expect(dueReminderKinds(event(), at(now))).toEqual(kinds);
  });

  it.each([
    ['ca', event(), 'Hi aniràs demà', 'Demà: «Concert» a les 19:00.'],
    ['es', event(), 'Irás mañana', 'Mañana: «Concert» a las 19:00.'],
    ['en', event(), 'Coming up tomorrow', 'Tomorrow: “Concert” at 19:00.'],
    ['fr', event(), 'Hi aniràs demà', 'Demà: «Concert» a les 19:00.'],
    ['ca', event({ schedule: '' }), 'Hi aniràs demà', 'Demà: «Concert».'],
    ['es', event({ schedule: '' }), 'Irás mañana', 'Mañana: «Concert».'],
    ['en', event({ schedule: '' }), 'Coming up tomorrow', 'Tomorrow: “Concert”.'],
  ])('en %s, «Demà: …» amb l’hora si en té', (language, evt, title, body) => {
    expect(reminderMessage(evt, language, 'day_before')).toEqual({ title, body });
  });

  it('un tipus desconegut fa servir el text del mateix dia', () => {
    expect(reminderMessage(event(), 'ca', 'altre')).toEqual(reminderMessage(event(), 'ca'));
  });

  describe('a la tasca programada', () => {
    const EVE = at('2026-12-09T17:10:00.000Z'); // 18:10 de la vigília
    const SAME_DAY = at('2026-12-10T17:10:00.000Z'); // 18:10 del dia, 50 min abans
    const ANNA = '64b7f0c2a1b2c3d4e5f60b01';
    const BEN = '64b7f0c2a1b2c3d4e5f60b02';
    const CARME = '64b7f0c2a1b2c3d4e5f60b03';
    const CONCERT = '6710f1c2a1b2c3d4e5f60b10';
    const MARKED = at('2026-12-01T10:00:00.000Z');
    let interactions;
    let users;
    let reminders;
    let send;
    const chain = (result) => ({ select: () => ({ lean: async () => result }) });
    const run = (now) => sendDueReminders(now, { send, pushEnabled: async () => true });

    beforeEach(() => {
      interactions = [
        { userId: ANNA, eventId: CONCERT, type: 'going', createdAt: MARKED },
        { userId: BEN, eventId: CONCERT, type: 'going', createdAt: MARKED },
      ];
      users = { [ANNA]: { _id: ANNA }, [BEN]: { _id: BEN, settings: { language: 'en' } }, [CARME]: { _id: CARME } };
      reminders = new Set();
      jest.spyOn(Event, 'find').mockImplementation(() => chain([{ _id: CONCERT, ...event() }]));
      jest.spyOn(Interaction, 'find').mockImplementation(({ type, notificacionsActives }) => chain(interactions.filter(
        (row) => row.type === type && (notificacionsActives === undefined || row.notificacionsActives === notificacionsActives))));
      jest.spyOn(User, 'find').mockImplementation(({ _id: { $in: ids }, ...filter }) => chain(ids.map((id) => users[id])
        .filter((user) => user && (filter['settings.eventReminders']?.$ne !== false || user.settings?.eventReminders !== false))));
      // Com l'índex únic (userId, eventId, kind).
      jest.spyOn(EventReminder, 'bulkWrite').mockImplementation(async (operations) => {
        const upsertedIds = {};
        operations.forEach(({ updateOne: { filter } }, index) => {
          const key = `${filter.userId}:${filter.eventId}:${filter.kind}`;
          if (!reminders.has(key)) { reminders.add(key); upsertedIds[index] = `r${index}`; }
        });
        return { upsertedIds };
      });
      send = jest.fn().mockResolvedValue({ sent: 1, failed: 0, removed: 0 });
    });
    afterEach(() => jest.restoreAllMocks());

    it('la vigília envia «Demà: …» en l’idioma de cadascú, amb el seu tipus de notificació', async () => {
      await expect(run(EVE)).resolves.toMatchObject({ events: 1, reserved: 2, delivered: 2 });
      const data = { type: 'event_reminder_day_before', eventId: CONCERT };
      expect(send).toHaveBeenCalledWith([ANNA], { title: 'Hi aniràs demà', body: 'Demà: «Concert» a les 19:00.', data });
      expect(send).toHaveBeenCalledWith([BEN], { title: 'Coming up tomorrow', body: 'Tomorrow: “Concert” at 19:00.', data });
      expect(EventReminder.bulkWrite.mock.calls[0][0][0].updateOne.filter).toEqual({ userId: ANNA, eventId: CONCERT, kind: 'day_before' });
    });

    it('cada tipus com a molt un cop: el del dia abans no es repeteix, i el del mateix dia també arriba', async () => {
      await run(EVE);
      await run(new Date(EVE.getTime() + REMINDER_INTERVAL_MS));
      expect(send).toHaveBeenCalledTimes(2);

      await run(SAME_DAY);
      await run(new Date(SAME_DAY.getTime() + REMINDER_INTERVAL_MS));
      expect(send).toHaveBeenCalledTimes(4);
      expect(send.mock.calls.slice(2).map(([, payload]) => payload.data.type)).toEqual(['event_reminder', 'event_reminder']);
      expect([...reminders].sort((a, b) => a.localeCompare(b))).toEqual([
        `${ANNA}:${CONCERT}:day_before`, `${ANNA}:${CONCERT}:same_day`, `${BEN}:${CONCERT}:day_before`, `${BEN}:${CONCERT}:same_day`,
      ]);
    });

    it('qui marca «Hi aniré» després de les 18:00 de la vigília no rep el del dia abans, però sí el del mateix dia', async () => {
      interactions.push({ userId: CARME, eventId: CONCERT, type: 'going', createdAt: at('2026-12-09T17:00:01.000Z') });
      await run(EVE);
      expect(send.mock.calls.flatMap(([ids]) => ids)).not.toContain(CARME);

      send.mockClear();
      await run(SAME_DAY);
      expect(send.mock.calls.flatMap(([ids]) => ids)).toContain(CARME);
    });

    it('una marca sense data (anterior a les dates automàtiques) sí que rep el del dia abans', async () => {
      interactions = [{ userId: CARME, eventId: CONCERT, type: 'going' }];
      await run(EVE);
      expect(send).toHaveBeenCalledWith([CARME], expect.objectContaining({ title: 'Hi aniràs demà' }));
    });

    it('respecta eventReminders i les alertes silenciades del preferit', async () => {
      users[BEN].settings.eventReminders = false;
      interactions.push({ userId: ANNA, eventId: CONCERT, type: 'favorite', notificacionsActives: false });
      await expect(run(EVE)).resolves.toMatchObject({ reserved: 0 });
      expect(send).not.toHaveBeenCalled();
    });
  });
});
