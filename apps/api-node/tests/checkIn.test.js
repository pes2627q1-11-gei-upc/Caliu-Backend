import { jest } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import Event from '../src/models/Event.js';
import Interaction from '../src/models/Interaction.js';
import Session from '../src/models/Session.js';
import User from '../src/models/User.js';
import app from '../src/app.js';

// #244: POST /events/{id}/check-in. Aquí es prova l'endpoint amb un check-in vàlid (dins del radi i de la
// franja). Els casos dins/fora del radi i de l'horari són a la #245. Models simulats, cap MongoDB.
const TEST_ENV = { JWT_SECRET: 'caliu-check-in-test-secret-of-32-bytes!!', JWT_TTL_SECONDS: '3600' };
const savedEnv = Object.fromEntries(Object.keys(TEST_ENV).map((name) => [name, process.env[name]]));

const USER_ID = '64b7f0c2a1b2c3d4e5f60731';
const EVENT_ID = '6710f1c2a1b2c3d4e5f60740';
const HOUR = 60 * 60 * 1000;
const VENUE = { lat: 41.3870, lng: 2.1701 }; // Plaça de Catalunya

let event;
let attendance;

const bearer = () => `Bearer ${jwt.sign({ jti: randomBytes(32).toString('hex'), sessionVersion: 0 }, TEST_ENV.JWT_SECRET, {
  algorithm: 'HS256', subject: USER_ID, issuer: 'caliu-api', audience: 'caliu-android', expiresIn: 3600,
})}`;
const checkIn = (body, { id = EVENT_ID, auth = true } = {}) => {
  const req = request(app).post(`/events/${id}/check-in`);
  return (auth ? req.set('Authorization', bearer()) : req).send(body);
};

beforeAll(() => Object.assign(process.env, TEST_ENV));
afterAll(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  const now = Date.now();
  event = {
    _id: EVENT_ID, title: 'Concert a la plaça',
    startDate: new Date(now - HOUR), endDate: new Date(now + HOUR),
    location: { type: 'Point', coordinates: [VENUE.lng, VENUE.lat] },
  };
  attendance = null;
  jest.spyOn(User, 'findById').mockReturnValue({ lean: async () => ({ _id: USER_ID, sessionVersion: 0 }) });
  jest.spyOn(Session, 'exists').mockResolvedValue({ _id: 'session' });
  jest.spyOn(Event, 'findById').mockImplementation(() => ({ lean: async () => event }));
  // Upsert simulat: crea l'assistència el primer cop i la retorna sense canvis després.
  jest.spyOn(Interaction, 'findOneAndUpdate').mockImplementation(async (filter, update) => {
    const updatedExisting = attendance !== null;
    attendance ??= { ...filter, ...update.$setOnInsert };
    return { value: attendance, lastErrorObject: { updatedExisting } };
  });
  jest.spyOn(Interaction, 'findOne').mockImplementation(() => ({ lean: async () => attendance }));
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('#244 POST /events/{id}/check-in', () => {
  it('desa l’assistència i respon 201 amb la distància i l’hora del check-in', async () => {
    const res = await checkIn({ lat: 41.3871, lng: 2.1702, accuracy: 15 });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      eventId: EVENT_ID, checkedInAt: expect.any(String), distanceMeters: 14, alreadyCheckedIn: false,
    });
    expect(Number.isNaN(Date.parse(res.body.checkedInAt))).toBe(false);
    expect(Interaction.findOneAndUpdate).toHaveBeenCalledWith(
      { userId: USER_ID, eventId: EVENT_ID, type: 'attended' },
      { $setOnInsert: { createdAt: expect.any(Date), updatedAt: expect.any(Date) } },
      { upsert: true, new: true, timestamps: false, includeResultMetadata: true, lean: true },
    );
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('és idempotent: repetir-lo respon 200 i conserva l’hora del primer check-in', async () => {
    const first = await checkIn(VENUE);
    const second = await checkIn(VENUE);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ alreadyCheckedIn: true, checkedInAt: first.body.checkedInAt, distanceMeters: 0 });
  });

  it('accepta "accuracy" opcional', async () => {
    expect((await checkIn(VENUE)).status).toBe(201);
  });

  it('supera dos check-ins simultanis (clau duplicada) retornant l’assistència existent', async () => {
    attendance = { userId: USER_ID, eventId: EVENT_ID, type: 'attended', createdAt: new Date('2026-12-02T18:00:00Z') };
    Interaction.findOneAndUpdate.mockRejectedValueOnce(Object.assign(new Error('E11000'), {
      code: 11000, keyPattern: { userId: 1, type: 1, eventId: 1 },
    }));
    const res = await checkIn(VENUE);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ alreadyCheckedIn: true, checkedInAt: '2026-12-02T18:00:00.000Z' });
  });

  it('propaga altres errors de Mongo com a 500 genèric', async () => {
    Interaction.findOneAndUpdate.mockRejectedValueOnce(Object.assign(new Error('mongodb://secret'), { code: 11000, keyPattern: { other: 1 } }));
    const res = await checkIn(VENUE);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Error intern del servidor' });
  });

  it.each([['un id no vàlid', 'no-es-un-id'], ['un esdeveniment inexistent', EVENT_ID]])('respon 404 amb %s', async (_name, id) => {
    event = null;
    const res = await checkIn(VENUE, { id });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Esdeveniment no trobat' });
    expect(Interaction.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['sense cos', undefined],
    ['sense lat', { lng: 2.17 }],
    ['amb lat com a text', { lat: '41.387', lng: 2.17 }],
    ['amb lat fora de rang', { lat: 91, lng: 2.17 }],
    ['amb lng fora de rang', { lat: 41.387, lng: -181 }],
    ['amb accuracy negativa', { ...VENUE, accuracy: -1 }],
    ['amb camps de més', { ...VENUE, userId: USER_ID }],
  ])('rebutja el cos %s amb 400 sense consultar Mongo', async (_name, body) => {
    const res = await checkIn(body);
    expect(res.status).toBe(400);
    expect(Object.keys(res.body)).toEqual(['error']);
    expect(Event.findById).not.toHaveBeenCalled();
  });

  it('exigeix una sessió vàlida', async () => {
    expect((await checkIn(VENUE, { auth: false })).status).toBe(401);
    Session.exists.mockResolvedValue(null);
    expect((await checkIn(VENUE)).status).toBe(401);
    expect(Interaction.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('un check-in rebutjat no desa cap assistència i retorna un codi estable', async () => {
    event.endDate = new Date(Date.now() - 2 * HOUR);
    event.startDate = new Date(Date.now() - 3 * HOUR);
    const res = await checkIn(VENUE);
    expect(res.status).toBe(422);
    expect(Object.keys(res.body).sort((a, b) => a.localeCompare(b))).toEqual(['code', 'error']);
    expect(Interaction.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

// #245: validació de l'assistència a través de l'endpoint (dins/fora del radi i de l'horari). Els límits
// exactes i la fórmula de la distància es proven a tests/checkInValidation.test.js.
describe('#245 POST /events/{id}/check-in: dins i fora del radi i de l’horari', () => {
  const METERS_PER_DEGREE = (Math.PI / 180) * 6_371_008.8;
  const north = (meters) => ({ lat: VENUE.lat + meters / METERS_PER_DEGREE, lng: VENUE.lng });
  const shiftEvent = (startHours, endHours) => {
    event.startDate = new Date(Date.now() + startHours * HOUR);
    event.endDate = new Date(Date.now() + endHours * HOUR);
  };

  it.each([0, 120, 199])('accepta el check-in a %i m durant l’esdeveniment i desa l’assistència', async (meters) => {
    const res = await checkIn(north(meters));
    expect(res.status).toBe(201);
    expect(res.body.distanceMeters).toBe(meters);
    expect(Interaction.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a 250 m', () => north(250), 'CHECK_IN_TOO_FAR'],
    ['a 2 km', () => north(2_000), 'CHECK_IN_TOO_FAR'],
    ['amb GPS imprecís', () => ({ ...VENUE, accuracy: 150 }), 'CHECK_IN_LOW_ACCURACY'],
  ])('rebutja el check-in %s amb 422', async (_name, position, code) => {
    const res = await checkIn(position());
    expect(res.status).toBe(422);
    expect(res.body.code).toBe(code);
    expect(Interaction.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['comença d’aquí a 20 min (dins del marge)', 1 / 3, 2, 201],
    ['ha acabat fa 20 min (dins del marge)', -2, -1 / 3, 201],
    ['comença d’aquí a 2 h', 2, 4, 422],
    ['ha acabat fa 1 h', -3, -1, 422],
    ['és d’aquí a una setmana', 7 * 24, 7 * 24 + 2, 422],
  ])('quan l’esdeveniment %s, respon %i', async (_name, startHours, endHours, status) => {
    shiftEvent(startHours, endHours);
    const res = await checkIn(VENUE);
    expect(res.status).toBe(status);
    if (status === 422) {
      expect(res.body.code).toBe('CHECK_IN_OUTSIDE_TIME_WINDOW');
      expect(Interaction.findOneAndUpdate).not.toHaveBeenCalled();
    }
  });

  // #397: sense una fi vàlida, s'admet fins al final del dia en què comença. Rellotge fix (només la data: els
  // temporitzadors continuen sent reals perquè supertest funcioni) a les 21:00 de Barcelona d'un acte que ha
  // començat a les 19:00: abans de la correcció, la franja s'hauria tancat a les 19:30.
  describe('#397 a mig esdeveniment sense una fi vàlida', () => {
    const START = new Date('2026-12-05T18:00:00Z'); // 19:00 a Barcelona
    beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-05T20:00:00Z'), advanceTimers: true }));
    afterEach(() => jest.useRealTimers());

    it.each([
      ['sense data de fi', undefined],
      ['amb la fi igual a l’inici', START],
    ])('%s, accepta el check-in', async (_name, endDate) => {
      Object.assign(event, { startDate: START, endDate });
      const res = await checkIn(VENUE);
      expect(res.status).toBe(201);
    });

    it('l’endemà ja no l’accepta', async () => {
      Object.assign(event, { startDate: START, endDate: undefined });
      jest.setSystemTime(new Date('2026-12-06T09:00:00Z'));
      const res = await checkIn(VENUE);
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('CHECK_IN_OUTSIDE_TIME_WINDOW');
    });
  });

  it('fora del radi i de l’horari, el motiu és l’horari', async () => {
    shiftEvent(-5, -4);
    const res = await checkIn(north(1_000));
    expect(res.body.code).toBe('CHECK_IN_OUTSIDE_TIME_WINDOW');
  });

  it('un esdeveniment sense ubicació respon CHECK_IN_NO_LOCATION', async () => {
    delete event.location;
    const res = await checkIn(VENUE);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('CHECK_IN_NO_LOCATION');
  });

  it('un intent rebutjat no impedeix un check-in vàlid després', async () => {
    expect((await checkIn(north(400))).status).toBe(422);
    expect((await checkIn(north(40))).status).toBe(201);
    expect(attendance).toMatchObject({ userId: USER_ID, eventId: EVENT_ID, type: 'attended' });
  });
});

describe('GET /events/{id}/check-in (seguiment de #434)', () => {
  const status = ({ id = EVENT_ID, auth = true } = {}) => {
    const req = request(app).get(`/events/${id}/check-in`);
    return auth ? req.set('Authorization', bearer()) : req;
  };
  let exists;

  beforeEach(() => {
    exists = jest.spyOn(Event, 'exists').mockResolvedValue({ _id: EVENT_ID });
    jest.spyOn(Interaction, 'findOne').mockImplementation(() => ({ select: () => ({ lean: async () => attendance }) }));
  });

  it('sense check-in, respon checkedIn false', async () => {
    const res = await status();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ eventId: EVENT_ID, checkedIn: false, checkedInAt: null });
    expect(Interaction.findOne).toHaveBeenCalledWith({ userId: USER_ID, eventId: EVENT_ID, type: 'attended' });
  });

  it('amb check-in, respon checkedIn true i l’hora, sense cap dada de l’esdeveniment', async () => {
    attendance = { _id: 'a1', createdAt: new Date('2026-12-15T18:05:00.000Z') };
    const res = await status({ id: EVENT_ID.toUpperCase() });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ eventId: EVENT_ID, checkedIn: true, checkedInAt: '2026-12-15T18:05:00.000Z' });
    expect(Event.findById).not.toHaveBeenCalled();
  });

  it.each(['no-es-un-id', '6710f1c2a1b2c3d4e5f60799'])('respon 404 si l’esdeveniment no existeix (%s)', async (id) => {
    exists.mockResolvedValue(null);
    const res = await status({ id });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Esdeveniment no trobat' });
    expect(Interaction.findOne).not.toHaveBeenCalled();
  });

  it('exigeix una sessió vàlida', async () => {
    const res = await status({ auth: false });
    expect(res.status).toBe(401);
    expect(Interaction.findOne).not.toHaveBeenCalled();
  });

  it('un error de MongoDB respon 500 sense detalls', async () => {
    exists.mockRejectedValue(new Error('mongodb://user:secret@host'));
    const res = await status();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Error intern del servidor' });
  });
});
