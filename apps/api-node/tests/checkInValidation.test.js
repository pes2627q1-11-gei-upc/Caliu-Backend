import {
  CHECK_IN_RADIUS_METERS, MAX_ACCURACY_METERS, TIME_MARGIN_MS, checkInWindow, distanceMeters, verifyCheckIn,
} from '../src/domain/checkIn.js';

// #245: validació de l'assistència (HU #42) dins i fora del radi i de l'horari. Lògica pura: hora fixa i
// coordenades calculades, sense base de dades ni temporitzadors.
const VENUE = { lat: 41.3870, lng: 2.1701 }; // Plaça de Catalunya
const START = new Date('2026-12-05T18:00:00Z');
const END = new Date('2026-12-05T21:00:00Z');
const DURING = new Date('2026-12-05T19:30:00Z');
const MS = 1;

// Metres per grau de latitud amb el radi terrestre que fa servir checkIn.js.
const METERS_PER_DEGREE = (Math.PI / 180) * 6_371_008.8;
// Punt a `meters` metres al nord de l'esdeveniment.
const north = (meters, extra = {}) => ({ lat: VENUE.lat + meters / METERS_PER_DEGREE, lng: VENUE.lng, ...extra });

const event = (overrides = {}) => ({
  startDate: START, endDate: END, location: { type: 'Point', coordinates: [VENUE.lng, VENUE.lat] }, ...overrides,
});

// Executa la validació i retorna l'error (o null si s'accepta).
function rejection(evt, position, now = DURING) {
  try {
    verifyCheckIn(evt, position, now);
    return null;
  } catch (err) {
    return err;
  }
}

const expectRejected = (err, code) => {
  expect(err).not.toBeNull();
  expect(err).toMatchObject({ status: 422, errorCode: code, isApiError: true });
};

describe('#245 distanceMeters (Haversine)', () => {
  it('és 0 per al mateix punt i simètrica', () => {
    const other = { lat: 41.4036, lng: 2.1744 }; // Sagrada Família
    expect(distanceMeters(VENUE, VENUE)).toBe(0);
    expect(distanceMeters(VENUE, other)).toBeCloseTo(distanceMeters(other, VENUE), 6);
  });

  it('un grau de latitud fa uns 111,2 km', () => {
    expect(distanceMeters({ lat: 41, lng: 2 }, { lat: 42, lng: 2 })).toBeCloseTo(METERS_PER_DEGREE, 3);
  });

  it('coincideix amb una distància real coneguda (Pl. Catalunya – Sagrada Família, ~1,9 km)', () => {
    const meters = distanceMeters(VENUE, { lat: 41.4036, lng: 2.1744 });
    expect(meters).toBeGreaterThan(1_800);
    expect(meters).toBeLessThan(1_900);
  });

  it('té en compte que un grau de longitud és més curt lluny de l’equador', () => {
    const oneDegreeEast = distanceMeters({ lat: 41.387, lng: 2 }, { lat: 41.387, lng: 3 });
    expect(oneDegreeEast).toBeCloseTo(METERS_PER_DEGREE * Math.cos((41.387 * Math.PI) / 180), -1);
  });

  it('dona mig meridià entre dos punts antipodals, sense errors d’arrodoniment', () => {
    expect(distanceMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 180 })).toBeCloseTo(180 * METERS_PER_DEGREE, 3);
  });
});

describe(`#245 radi: com a màxim ${CHECK_IN_RADIUS_METERS} m`, () => {
  it.each([0, 50, 150, 199, CHECK_IN_RADIUS_METERS])('accepta l’usuari a %i m i en retorna la distància', (meters) => {
    expect(verifyCheckIn(event(), north(meters), DURING)).toBe(meters);
  });

  it('el límit arrodoneix al metre: 200,4 m s’accepta i 200,6 m no', () => {
    expect(verifyCheckIn(event(), north(200.4), DURING)).toBe(200);
    expectRejected(rejection(event(), north(200.6)), 'CHECK_IN_TOO_FAR');
  });

  it.each([201, 300, 1_000, 50_000])('rebutja l’usuari a %i m amb CHECK_IN_TOO_FAR i la distància al missatge', (meters) => {
    const err = rejection(event(), north(meters));
    expectRejected(err, 'CHECK_IN_TOO_FAR');
    expect(err.message).toContain(`Ets a ${meters} m`);
  });

  it('el radi val en qualsevol direcció, no només cap al nord', () => {
    const lngPerMeter = 1 / (METERS_PER_DEGREE * Math.cos((VENUE.lat * Math.PI) / 180));
    expect(verifyCheckIn(event(), { lat: VENUE.lat, lng: VENUE.lng + 150 * lngPerMeter }, DURING)).toBe(150);
    expectRejected(rejection(event(), { lat: VENUE.lat, lng: VENUE.lng - 250 * lngPerMeter }), 'CHECK_IN_TOO_FAR');
  });
});

describe('#245 franja horària: de 30 min abans de l’inici a 30 min després de la fi', () => {
  const opensAt = new Date(START.getTime() - TIME_MARGIN_MS);
  const closesAt = new Date(END.getTime() + TIME_MARGIN_MS);

  it('checkInWindow aplica el marge a tots dos extrems', () => {
    expect(TIME_MARGIN_MS).toBe(30 * 60 * 1000);
    expect(checkInWindow(event())).toEqual({ opensAt, closesAt });
  });

  it.each([
    ['just a l’obertura (30 min abans de l’inici)', opensAt],
    ['a l’inici', START],
    ['durant l’esdeveniment', DURING],
    ['a la fi', END],
    ['just al tancament (30 min després de la fi)', closesAt],
  ])('accepta el check-in %s', (_name, now) => {
    expect(verifyCheckIn(event(), VENUE, now)).toBe(0);
  });

  it.each([
    ['1 ms abans de l’obertura', new Date(opensAt.getTime() - MS), 'encara no ha començat'],
    ['l’endemà de l’inici però abans d’hora', new Date('2026-12-04T19:00:00Z'), 'encara no ha començat'],
    ['1 ms després del tancament', new Date(closesAt.getTime() + MS), 'ja ha acabat'],
    ['l’endemà', new Date('2026-12-06T19:00:00Z'), 'ja ha acabat'],
  ])('rebutja el check-in %s amb CHECK_IN_OUTSIDE_TIME_WINDOW', (_name, now, message) => {
    const err = rejection(event(), VENUE, now);
    expectRejected(err, 'CHECK_IN_OUTSIDE_TIME_WINDOW');
    expect(err.message).toContain(message);
  });

  it('un esdeveniment de diversos dies (format de l’agenda) admet check-in qualsevol dia', () => {
    const exhibition = event({
      startDate: new Date('2026-11-30T23:00:00Z'), endDate: new Date('2027-01-31T22:59:59Z'), // 1 des. – 31 gen., hora local
    });
    expect(verifyCheckIn(exhibition, VENUE, new Date('2026-12-24T11:00:00Z'))).toBe(0);
    expectRejected(rejection(exhibition, VENUE, new Date('2027-02-01T10:00:00Z')), 'CHECK_IN_OUTSIDE_TIME_WINDOW');
  });

  describe('#397 sense una fi vàlida, s’admet a mig esdeveniment', () => {
    // 5 de desembre, hora de Barcelona (UTC+1): l'esdeveniment comença a les 19:00 locals.
    const END_OF_DAY = new Date('2026-12-05T23:00:00Z'); // 00:00 locals del 6 de desembre
    const LATE = new Date('2026-12-05T22:00:00Z'); // 23:00 locals, molt més enllà de l'inici + 30 min

    it.each([
      ['sense data de fi', { endDate: undefined }],
      ['amb data de fi null', { endDate: null }],
      ['amb la fi igual a l’inici', { endDate: START }],
      ['amb la fi anterior a l’inici', { endDate: new Date(START.getTime() - 60_000) }],
    ])('%s, la franja dura fins al final del dia en què comença', (_name, overrides) => {
      const noDuration = event(overrides);
      expect(checkInWindow(noDuration)).toEqual({
        opensAt: new Date(START.getTime() - TIME_MARGIN_MS),
        closesAt: new Date(END_OF_DAY.getTime() + TIME_MARGIN_MS),
      });
      expect(verifyCheckIn(noDuration, VENUE, DURING)).toBe(0);
      expect(verifyCheckIn(noDuration, VENUE, LATE)).toBe(0);
      expectRejected(rejection(noDuration, VENUE, new Date('2026-12-06T10:00:00Z')), 'CHECK_IN_OUTSIDE_TIME_WINDOW');
    });

    it('amb la fi a les 00:00 locals (data sense hora), cobreix tot aquell dia com a l’app', () => {
      const midnight = new Date('2026-12-04T23:00:00Z'); // 00:00 locals del 5 de desembre
      const dateOnly = event({ startDate: midnight, endDate: midnight });
      expect(checkInWindow(dateOnly).closesAt).toEqual(new Date(END_OF_DAY.getTime() + TIME_MARGIN_MS));
      expect(verifyCheckIn(dateOnly, VENUE, DURING)).toBe(0);
      expectRejected(rejection(dateOnly, VENUE, new Date(END_OF_DAY.getTime() + TIME_MARGIN_MS + MS)),
        'CHECK_IN_OUTSIDE_TIME_WINDOW');
    });

    it('un esdeveniment de diversos dies amb la fi a les 00:00 locals admet check-in l’últim dia', () => {
      const multiDay = event({
        startDate: new Date('2026-12-02T23:00:00Z'), endDate: new Date('2026-12-04T23:00:00Z'), // 3 – 5 des., locals
      });
      expect(verifyCheckIn(multiDay, VENUE, DURING)).toBe(0);
      expect(checkInWindow(multiDay).closesAt).toEqual(new Date(END_OF_DAY.getTime() + TIME_MARGIN_MS));
    });

    it('el final del dia té en compte l’horari d’estiu (UTC+2)', () => {
      const summer = event({ startDate: new Date('2026-07-10T17:00:00Z'), endDate: undefined }); // 19:00 locals
      expect(checkInWindow(summer).closesAt).toEqual(new Date(new Date('2026-07-10T22:00:00Z').getTime() + TIME_MARGIN_MS));
    });

    it('una fi real amb hora es respecta: no s’allarga fins al final del dia', () => {
      expect(checkInWindow(event()).closesAt).toEqual(new Date(END.getTime() + TIME_MARGIN_MS));
      expectRejected(rejection(event(), VENUE, LATE), 'CHECK_IN_OUTSIDE_TIME_WINDOW');
    });
  });

  it('accepta dates en format text (documents sense hidratar)', () => {
    const textDates = event({ startDate: START.toISOString(), endDate: END.toISOString() });
    expect(verifyCheckIn(textDates, VENUE, DURING)).toBe(0);
  });

  it('sense "now", fa servir l’hora actual', () => {
    const live = event({ startDate: new Date(Date.now() - 60_000), endDate: new Date(Date.now() + 60_000) });
    expect(verifyCheckIn(live, north(10))).toBe(10);
    const past = event({ startDate: new Date(Date.now() - 3 * 3_600_000), endDate: new Date(Date.now() - 2 * 3_600_000) });
    expect(() => verifyCheckIn(past, VENUE)).toThrow(expect.objectContaining({ errorCode: 'CHECK_IN_OUTSIDE_TIME_WINDOW' }));
  });
});

describe('#245 combinacions de radi i horari', () => {
  it.each([
    ['dins del radi i de l’horari', north(100), DURING, null],
    ['dins del radi i fora de l’horari', north(100), new Date(END.getTime() + 2 * TIME_MARGIN_MS), 'CHECK_IN_OUTSIDE_TIME_WINDOW'],
    ['fora del radi i dins de l’horari', north(500), DURING, 'CHECK_IN_TOO_FAR'],
    // Primer es mira l'horari: no cal la ubicació per saber que l'esdeveniment no és ara.
    ['fora del radi i de l’horari', north(500), new Date(START.getTime() - 2 * TIME_MARGIN_MS), 'CHECK_IN_OUTSIDE_TIME_WINDOW'],
  ])('%s', (_name, position, now, code) => {
    const err = rejection(event(), position, now);
    if (code === null) expect(err).toBeNull();
    else expectRejected(err, code);
  });
});

describe(`#245 precisió del GPS: com a màxim ${MAX_ACCURACY_METERS} m`, () => {
  it.each([undefined, 0, 25, MAX_ACCURACY_METERS])('accepta accuracy=%p', (accuracy) => {
    expect(verifyCheckIn(event(), north(50, { accuracy }), DURING)).toBe(50);
  });

  it.each([MAX_ACCURACY_METERS + 0.1, 500])('rebutja accuracy=%p amb CHECK_IN_LOW_ACCURACY', (accuracy) => {
    expectRejected(rejection(event(), north(50, { accuracy })), 'CHECK_IN_LOW_ACCURACY');
  });

  it('una ubicació imprecisa es rebutja abans de mirar la distància', () => {
    expectRejected(rejection(event(), north(5_000, { accuracy: 300 })), 'CHECK_IN_LOW_ACCURACY');
  });

  it('la precisió no amplia el radi: a 250 m amb accuracy=80 continua fora', () => {
    expectRejected(rejection(event(), north(250, { accuracy: 80 })), 'CHECK_IN_TOO_FAR');
  });
});

describe('#245 esdeveniment sense ubicació', () => {
  it.each([
    ['sense location', { location: undefined }],
    ['amb coordenades buides', { location: { type: 'Point', coordinates: [] } }],
    ['amb coordenades no numèriques', { location: { type: 'Point', coordinates: ['2.17', '41.38'] } }],
  ])('rebutja el check-in %s amb CHECK_IN_NO_LOCATION', (_name, overrides) => {
    expectRejected(rejection(event(overrides), VENUE), 'CHECK_IN_NO_LOCATION');
  });

  it('fora de l’horari, l’error és de franja encara que no tingui ubicació', () => {
    expectRejected(rejection(event({ location: undefined }), VENUE, new Date('2027-01-01T00:00:00Z')), 'CHECK_IN_OUTSIDE_TIME_WINDOW');
  });

  it('llegeix les coordenades en l’ordre GeoJSON [longitud, latitud]', () => {
    const swapped = event({ location: { type: 'Point', coordinates: [VENUE.lat, VENUE.lng] } });
    expectRejected(rejection(swapped, VENUE), 'CHECK_IN_TOO_FAR');
  });
});
