import { jest } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import {
  LOCATION_MAX_AGE_MS, MAX_LISTED_EVENTS, NEW_EVENT_DAYS, isNearbyHour, nearbyDay, nearbyEventFilter, nearbyMessage,
  nearbyRecipientFilter, parseLocationBody,
} from '../src/domain/nearbyEvents.js';
import { textHash } from '../src/domain/eventTranslation.js';
import { describeNearbyEvents, scheduleNearbyEvents, sendNearbyEvents } from '../src/jobs/nearbyEvents.js';
import Event from '../src/models/Event.js';
import Interaction from '../src/models/Interaction.js';
import { NearbyDigest, NearbyEventNotice } from '../src/models/NearbyNotification.js';
import Session from '../src/models/Session.js';
import User from '../src/models/User.js';

// #401: daily notification of new nearby events. Pure logic, the task with mocked models and the location
// endpoints. The test with real MongoDB (geographic query, unique indexes) is in
// tests/integration/nearbyNotifications.integration.js.
const ANNA = '64b7f0c2a1b2c3d4e5f60a01';
const BERNAT = '64b7f0c2a1b2c3d4e5f60a02';
const E1 = '6710f1c2a1b2c3d4e5f60a11';
const E2 = '6710f1c2a1b2c3d4e5f60a12';
const E3 = '6710f1c2a1b2c3d4e5f60a13';
const E4 = '6710f1c2a1b2c3d4e5f60a14';
const NOON = new Date('2026-12-14T11:00:00Z'); // 12:00 in Barcelona
const DAY_MS = 24 * 60 * 60 * 1000;

describe('#401 lògica dels esdeveniments propers', () => {
  it('parseLocationBody arrodoneix a 2 decimals (uns 1 km)', () => {
    expect(parseLocationBody({ lat: 41.387054, lng: 2.170047 })).toEqual({ lat: 41.39, lng: 2.17 });
    expect(parseLocationBody({ lat: -90, lng: 180 })).toEqual({ lat: -90, lng: 180 });
  });

  it.each([
    [{ lat: 41.4 }],
    [{ lat: '41.4', lng: 2.1 }],
    [{ lat: 91, lng: 2.1 }],
    [{ lat: 41.4, lng: -180.5 }],
    [{ lat: Number.NaN, lng: 2.1 }],
    [{ lat: 41.4, lng: 2.1, accuracy: 10 }],
    [null],
  ])('parseLocationBody rebutja %j', (body) => {
    expect(() => parseLocationBody(body)).toThrow(expect.objectContaining({ status: 400 }));
  });

  it('el dia i la franja són en hora de Barcelona', () => {
    expect(nearbyDay(new Date('2026-12-14T22:59:00Z'))).toBe('2026-12-14');
    expect(nearbyDay(new Date('2026-12-14T23:00:00Z'))).toBe('2026-12-15');
    expect(nearbyDay(new Date('2027-01-05T10:00:00Z'))).toBe('2027-01-05');
    // Winter (UTC+1): from 10:00 to 20:59 local time.
    expect(isNearbyHour(new Date('2026-12-14T08:59:00Z'))).toBe(false);
    expect(isNearbyHour(new Date('2026-12-14T09:00:00Z'))).toBe(true);
    expect(isNearbyHour(new Date('2026-12-14T19:59:00Z'))).toBe(true);
    expect(isNearbyHour(new Date('2026-12-14T20:00:00Z'))).toBe(false);
    // Summer (UTC+2).
    expect(isNearbyHour(new Date('2026-07-14T08:00:00Z'))).toBe(true);
    expect(isNearbyHour(new Date('2026-07-14T19:00:00Z'))).toBe(false);
  });

  it('els filtres demanen ubicació recent, nearbyEvents i esdeveniments nous dins del radi', () => {
    expect(nearbyRecipientFilter(NOON)).toEqual({
      'approxLocation.updatedAt': { $gte: new Date(NOON.getTime() - LOCATION_MAX_AGE_MS) },
      'settings.nearbyEvents': { $ne: false },
      block: { $exists: false },
    });
    expect(nearbyEventFilter({ lat: 41.39, lng: 2.17 }, 10, NOON)).toEqual({
      archivedAt: null,
      createdAt: { $gte: new Date(NOON.getTime() - NEW_EVENT_DAYS * DAY_MS) },
      endDate: { $gte: NOON },
      location: { $geoWithin: { $centerSphere: [[2.17, 41.39], 10 / 6378.1] } },
    });
  });

  it('el text anomena com a molt 3 esdeveniments i compta la resta, en l’idioma de l’usuari', () => {
    const concert = {
      title: 'Concert', sourceLanguage: 'ca',
      translations: { es: { title: { text: 'Concierto', sourceHash: textHash('Concert') } } },
    };
    const fira = { title: 'Fira' };
    const teatre = { title: 'Teatre' };
    expect(MAX_LISTED_EVENTS).toBe(3);
    expect(nearbyMessage([concert], 1)).toEqual({ title: 'Nous esdeveniments a prop teu', body: '«Concert»' });
    expect(nearbyMessage([concert, fira], 2).body).toBe('«Concert» i «Fira»');
    expect(nearbyMessage([concert, fira, teatre], 5, 'es'))
      .toEqual({ title: 'Nuevos eventos cerca de ti', body: '«Concierto», «Fira», «Teatre» y 2 más' });
    expect(nearbyMessage([fira], 2, 'en')).toEqual({ title: 'New events near you', body: '“Fira” and 1 more' });
    expect(nearbyMessage([fira], 1, 'fr').title).toBe('Nous esdeveniments a prop teu');
  });
});

describe('#401 sendNearbyEvents', () => {
  let users;
  let events;
  let known;
  let noticed;
  let digests;
  let send;
  const chain = (value) => {
    const query = { sort: () => query, limit: () => query, select: () => query, lean: async () => value };
    return query;
  };
  const run = (options = {}) => sendNearbyEvents(NOON, { send, pushEnabled: async () => true, ...options });

  beforeEach(() => {
    users = [
      { _id: ANNA, approxLocation: { lat: 41.39, lng: 2.17 } },
      { _id: BERNAT, approxLocation: { lat: 41.98, lng: 2.82 }, proximitatKm: 25, settings: { language: 'es' } },
    ];
    events = { [ANNA]: [{ _id: E1, title: 'Concert' }, { _id: E2, title: 'Fira' }], [BERNAT]: [] };
    known = [];
    noticed = [];
    digests = new Set();
    send = jest.fn(async () => ({ sent: 1, failed: 0 }));
    jest.spyOn(NearbyDigest, 'distinct').mockImplementation(async () => [...digests].map((key) => key.split(':')[0]));
    jest.spyOn(User, 'find').mockImplementation(() => chain(users));
    jest.spyOn(Interaction, 'distinct').mockImplementation(async () => known);
    jest.spyOn(NearbyEventNotice, 'distinct').mockImplementation(async () => noticed);
    jest.spyOn(Event, 'find').mockImplementation((filter) => {
      const owner = users.find((user) => user.approxLocation.lng === filter.location.$geoWithin.$centerSphere[0][0]);
      const excluded = filter._id.$nin.map(String);
      return chain(events[owner._id].filter((event) => !excluded.includes(event._id)));
    });
    // Like the unique index: a second notification on the same day fails with E11000.
    jest.spyOn(NearbyDigest, 'create').mockImplementation(async ({ userId, day }) => {
      const key = `${userId}:${day}`;
      if (digests.has(key)) throw Object.assign(new Error('E11000'), { code: 11000 });
      digests.add(key);
    });
    jest.spyOn(NearbyEventNotice, 'bulkWrite').mockResolvedValue({});
    // The location is still the same when reserving (see the deletion-during-run case).
    jest.spyOn(User, 'exists').mockResolvedValue({ _id: 'present' });
    jest.spyOn(Event, 'countDocuments').mockResolvedValue(0);
  });
  afterEach(() => jest.restoreAllMocks());

  it('fora de la franja o sense Firebase, no consulta res', async () => {
    await expect(sendNearbyEvents(new Date('2026-12-14T06:00:00Z'), { send, pushEnabled: async () => true }))
      .resolves.toMatchObject({ outsideHours: true, notified: 0 });
    await expect(run({ pushEnabled: async () => false })).resolves.toMatchObject({ disabled: true, notified: 0 });
    expect(User.find).not.toHaveBeenCalled();
  });

  it('avisa qui té esdeveniments nous a prop, amb les dades per obrir el primer', async () => {
    await expect(run()).resolves.toEqual({ users: 2, notified: 1, delivered: 1, rejected: 0, skipped: 0, errors: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith([ANNA], {
      title: 'Nous esdeveniments a prop teu', body: '«Concert» i «Fira»', data: { type: 'nearby_event', eventId: E1 },
    });
    expect(NearbyDigest.create).toHaveBeenCalledWith({ userId: ANNA, day: '2026-12-14', sentAt: NOON });
    expect(NearbyEventNotice.bulkWrite).toHaveBeenCalledWith([E1, E2].map((eventId) => ({
      updateOne: { filter: { userId: ANNA, eventId }, update: { $setOnInsert: { sentAt: NOON } }, upsert: true },
    })), { ordered: false });
    // Uses each user's radius: the default one (10 km) or proximitatKm.
    expect(Event.find.mock.calls.map(([filter]) => filter.location.$geoWithin.$centerSphere[1] * 6378.1))
      .toEqual([10, 25].map((km) => expect.closeTo(km, 9)));
  });

  it('no anomena els esdeveniments que ja coneix ni els d’avisos anteriors', async () => {
    known = [E1];
    noticed = [E2];
    events[ANNA].push({ _id: E3, title: 'Teatre' });
    await run();
    expect(Event.find.mock.calls[0][0]._id).toEqual({ $nin: [E1, E2] });
    expect(send).toHaveBeenCalledWith([ANNA], expect.objectContaining({ body: '«Teatre»' }));
  });

  it('si la ubicació s’esborra mentre es busquen els esdeveniments, no reserva ni envia res', async () => {
    let releaseQuery;
    const query = new Promise((resolve) => { releaseQuery = resolve; });
    Event.find.mockImplementation(() => {
      const chained = { sort: () => chained, limit: () => chained, select: () => chained, lean: () => query };
      return chained;
    });
    let locationKept = true;
    User.exists.mockImplementation(async () => (locationKept ? { _id: ANNA } : null));
    users = [users[0]];

    const running = run();
    // While the query is paused, the user deletes the location (DELETE /users/me/location).
    await new Promise((resolve) => setImmediate(resolve));
    locationKept = false;
    releaseQuery([{ _id: E1, title: 'Concert' }]);

    await expect(running).resolves.toMatchObject({ notified: 0, errors: 0 });
    expect(NearbyDigest.create).not.toHaveBeenCalled();
    expect(NearbyEventNotice.bulkWrite).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    // It is checked with the same location used for the search and with nearbyEvents.
    expect(User.exists).toHaveBeenCalledWith({
      _id: ANNA, ...nearbyRecipientFilter(NOON), 'approxLocation.lat': 41.39, 'approxLocation.lng': 2.17,
    });
  });

  it('amb més esdeveniments dels que es llegeixen, compta el total real', async () => {
    events[ANNA] = Array.from({ length: 50 }, (_, index) => ({ _id: `e${index}`, title: `Acte ${index + 1}` }));
    Event.countDocuments.mockResolvedValue(72);
    await run();
    expect(Event.countDocuments).toHaveBeenCalledWith(Event.find.mock.calls[0][0]);
    expect(send).toHaveBeenCalledWith([ANNA], expect.objectContaining({ body: '«Acte 1», «Acte 2», «Acte 3» i 69 més' }));
  });

  it('anomena com a molt 3 esdeveniments i només els anomenats queden com a avisats', async () => {
    events[ANNA] = [E1, E2, E3, E4].map((id, index) => ({ _id: id, title: `Acte ${index + 1}` }));
    await run();
    expect(send).toHaveBeenCalledWith([ANNA], expect.objectContaining({ body: '«Acte 1», «Acte 2», «Acte 3» i 1 més' }));
    expect(NearbyEventNotice.bulkWrite.mock.calls[0][0]).toHaveLength(3);
  });

  it('com a molt un avís al dia: no repeteix encara que la tasca torni a passar', async () => {
    await run();
    events[ANNA].push({ _id: E3, title: 'Teatre' });
    await expect(run()).resolves.toMatchObject({ notified: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    // If another instance has already reserved it between the query and the reservation, it is not sent either.
    jest.spyOn(NearbyDigest, 'distinct').mockResolvedValue([]);
    await expect(run()).resolves.toMatchObject({ notified: 0 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('compta els avisos sense dispositiu i els errors, i continua amb la resta d’usuaris', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    events[BERNAT] = [{ _id: E3, title: 'Teatre' }];
    send.mockResolvedValueOnce({ skipped: true }).mockRejectedValueOnce(Object.assign(new Error('fcm'), { name: 'FirebaseError' }));
    await expect(run()).resolves.toEqual({ users: 2, notified: 2, delivered: 0, rejected: 0, skipped: 1, errors: 1 });
    expect(log).toHaveBeenCalledWith('No s’ha pogut enviar un avís d’esdeveniments propers', 'FirebaseError');
  });

  it('un error en reservar es compta com a error', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    NearbyDigest.create.mockRejectedValueOnce(new Error('mongo'));
    await expect(run()).resolves.toMatchObject({ notified: 0, errors: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it('per defecte envia amb la categoria nearbyEvents (sense Firebase, compta com a omès)', async () => {
    await expect(run({ send: undefined })).resolves.toMatchObject({ notified: 1, skipped: 1 });
  });

  it('sense opcions, comprova si Firebase està configurat (als tests no ho està)', async () => {
    await expect(sendNearbyEvents(NOON)).resolves.toMatchObject({ disabled: true });
  });

  it('describeNearbyEvents només escriu si s’ha avisat algú o hi ha errors', () => {
    expect(describeNearbyEvents({ users: 3, notified: 0, delivered: 0, rejected: 0, skipped: 0, errors: 0 })).toBeNull();
    expect(describeNearbyEvents({ users: 3, notified: 2, delivered: 2, rejected: 0, skipped: 0, errors: 1 }))
      .toBe('Esdeveniments propers — usuaris revisats: 3, avisos: 2, dispositius lliurats a FCM: 2, '
        + 'dispositius rebutjats: 0, avisos sense dispositiu: 0, usuaris amb error: 1');
  });

  it('scheduleNearbyEvents l’executa ara i després cada hora', async () => {
    jest.useFakeTimers();
    try {
      const runJob = jest.fn(async () => ({ users: 0, notified: 0, errors: 0 }));
      const job = scheduleNearbyEvents({ run: runJob, clock: () => NOON });
      await job.firstRun;
      expect(runJob).toHaveBeenCalledWith(NOON);
      await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
      expect(runJob).toHaveBeenCalledTimes(2);
      job.stop();
      await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
      expect(runJob).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('#401 PUT i DELETE /users/me/location', () => {
  const SECRET = 'caliu-nearby-events-test-secret-32-bytes!';
  const savedSecret = process.env.JWT_SECRET;
  const bearer = () => `Bearer ${jwt.sign({ jti: randomBytes(32).toString('hex'), sessionVersion: 0 }, SECRET, {
    algorithm: 'HS256', subject: ANNA, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
  })}`;

  beforeAll(() => { process.env.JWT_SECRET = SECRET; });
  afterAll(() => {
    if (savedSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = savedSecret;
  });
  beforeEach(() => {
    jest.spyOn(User, 'findById').mockReturnValue({ lean: async () => ({ _id: ANNA, sessionVersion: 0 }) });
    jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
    jest.spyOn(User, 'updateOne').mockResolvedValue({ matchedCount: 1 });
  });
  afterEach(() => jest.restoreAllMocks());

  it('desa la ubicació arrodonida amb la data i respon 204', async () => {
    const before = Date.now();
    const res = await request(app).put('/users/me/location').set('Authorization', bearer()).send({ lat: 41.38705, lng: 2.17004 });
    expect(res.status).toBe(204);
    const [filter, update] = User.updateOne.mock.calls[0];
    expect(filter).toEqual({ _id: ANNA });
    expect(update.$set.approxLocation).toMatchObject({ lat: 41.39, lng: 2.17 });
    expect(update.$set.approxLocation.updatedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('rebutja una ubicació no vàlida sense desar res', async () => {
    const res = await request(app).put('/users/me/location').set('Authorization', bearer()).send({ lat: 100, lng: 2 });
    expect(res.status).toBe(400);
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  it('DELETE l’esborra i respon 204', async () => {
    const res = await request(app).delete('/users/me/location').set('Authorization', bearer());
    expect(res.status).toBe(204);
    expect(User.updateOne).toHaveBeenCalledWith({ _id: ANNA }, { $unset: { approxLocation: 1 } });
  });

  it('un error de MongoDB respon 500 sense detalls', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    User.updateOne.mockRejectedValue(new Error('mongodb://user:secret@host'));
    const put = await request(app).put('/users/me/location').set('Authorization', bearer()).send({ lat: 41, lng: 2 });
    const del = await request(app).delete('/users/me/location').set('Authorization', bearer());
    expect([put.status, del.status]).toEqual([500, 500]);
    expect(put.body).toEqual({ error: 'Error intern del servidor' });
  });

  it('exigeix una sessió vàlida', async () => {
    expect((await request(app).put('/users/me/location').send({ lat: 41, lng: 2 })).status).toBe(401);
    expect((await request(app).delete('/users/me/location')).status).toBe(401);
    expect(User.updateOne).not.toHaveBeenCalled();
  });
});
