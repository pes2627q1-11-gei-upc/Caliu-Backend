import {
  accentInsensitiveRegex,
  DEFAULT_NEARBY_RADIUS_KM,
  parseEventQuery,
  MAX_NEARBY_LIMIT,
  parseNearbyQuery,
  parseSearchQuery,
  QueryError,
} from '../src/domain/eventQuery.js';

const NOW = new Date('2026-10-15T10:00:00Z');

describe('parseEventQuery', () => {
  it('per defecte mostra només els events que no han acabat, pàgina 1 i límit 20', () => {
    const r = parseEventQuery({}, NOW);
    expect(r.filter.endDate.$gte).toEqual(NOW);
    expect(r.geo).toBeNull();
    expect(r.page).toBe(1);
    expect(r.limit).toBe(20);
    expect(r.skip).toBe(0);
  });

  it('accepta categories separades per comes', () => {
    const r = parseEventQuery({ category: 'Música,Teatre' }, NOW);
    expect(r.filter.categories).toEqual({ $in: ['Música', 'Teatre'] });
  });

  it('calcula el filtre de proximitat en metres', () => {
    const r = parseEventQuery({ lat: '41.38', lng: '2.17', radiusKm: '5' }, NOW);
    expect(r.geo).toEqual({ lat: 41.38, lng: 2.17, maxDistance: 5000 });
  });

  it('rebutja lat sense lng', () => {
    expect(() => parseEventQuery({ lat: '41.38' }, NOW)).toThrow(QueryError);
  });

  it('rebutja radiusKm sense coordenades', () => {
    expect(() => parseEventQuery({ radiusKm: '5' }, NOW)).toThrow(QueryError);
  });

  it('rebutja dates invàlides i rangs invertits', () => {
    expect(() => parseEventQuery({ from: 'xxx' }, NOW)).toThrow(QueryError);
    expect(() =>
      parseEventQuery({ from: '2026-10-20T00:00:00Z', to: '2026-10-19T00:00:00Z' }, NOW),
    ).toThrow(QueryError);
  });

  describe('filtre per comarca i municipi', () => {
    const matches = (rx, text) => rx.test(text);

    it('sense paràmetres no afegeix cap filtre de lloc', () => {
      const { filter } = parseEventQuery({}, NOW);
      expect(filter.comarca).toBeUndefined();
      expect(filter.municipality).toBeUndefined();
    });

    it('accepta "municipi" i filtra el camp municipality', () => {
      const { filter } = parseEventQuery({ municipi: 'Girona' }, NOW);
      expect(filter.municipality.$in).toHaveLength(1);
      expect(matches(filter.municipality.$in[0], 'Girona')).toBe(true);
    });

    it('manté "municipality" com a àlies de "municipi"', () => {
      const { filter } = parseEventQuery({ municipality: 'Girona' }, NOW);
      expect(matches(filter.municipality.$in[0], 'Girona')).toBe(true);
    });

    it('combina "municipi" i "municipality" si venen tots dos', () => {
      const { filter } = parseEventQuery({ municipi: 'Girona', municipality: 'Salt' }, NOW);
      expect(filter.municipality.$in).toHaveLength(2);
    });

    it('la coincidència és del nom complet: "Barcelona" no troba "Barcelonès"', () => {
      const { filter } = parseEventQuery({ municipi: 'Barcelona', comarca: 'Barcelonès' }, NOW);
      const [mun] = filter.municipality.$in;
      const [com] = filter.comarca.$in;
      expect(matches(mun, 'Barcelona')).toBe(true);
      expect(matches(mun, 'Barcelonès')).toBe(false);
      expect(matches(mun, 'Nova Barcelona')).toBe(false);
      expect(matches(com, 'Barcelonès')).toBe(true);
      expect(matches(com, 'Barcelona')).toBe(false);
    });

    it('ignora majúscules i accents en ambdós sentits', () => {
      const { filter } = parseEventQuery({ comarca: 'valles occidental', municipi: 'VILAFRANCA DEL PENEDÈS' }, NOW);
      expect(matches(filter.comarca.$in[0], 'Vallès Occidental')).toBe(true);
      expect(matches(filter.municipality.$in[0], 'Vilafranca del Penedes')).toBe(true);
      expect(matches(filter.municipality.$in[0], 'Vilafranca del Penedès')).toBe(true);
    });

    it('accepta diversos valors separats per coma o repetits', () => {
      const a = parseEventQuery({ comarca: 'Gironès, Baix Ebre' }, NOW).filter;
      expect(a.comarca.$in).toHaveLength(2);
      expect(matches(a.comarca.$in[1], 'Baix Ebre')).toBe(true);
      const b = parseEventQuery({ comarca: ['Gironès', 'Baix Ebre'] }, NOW).filter;
      expect(b.comarca.$in).toHaveLength(2);
    });

    it('ignora valors buits', () => {
      const { filter } = parseEventQuery({ comarca: '  ', municipi: ',' }, NOW);
      expect(filter.comarca).toBeUndefined();
      expect(filter.municipality).toBeUndefined();
    });

    it('escapa els caràcters especials: no s\'interpreten com a regex', () => {
      const { filter } = parseEventQuery({ municipi: '.*' }, NOW);
      const [rx] = filter.municipality.$in;
      expect(matches(rx, 'Girona')).toBe(false);
      expect(matches(rx, '.*')).toBe(true);
    });

    it('també s\'aplica a la cerca per text (GET /events/search)', () => {
      const { filter } = parseSearchQuery({ q: 'jazz', comarca: 'Gironès' }, NOW);
      expect(matches(filter.comarca.$in[0], 'Gironès')).toBe(true);
    });
  });

  describe('filtre per preu (price)', () => {
    it('sense paràmetre "price" no afegeix filtre de preu', () => {
      const { filter } = parseEventQuery({}, NOW);
      expect(filter.price).toBeUndefined();
    });

    it('accepta price=free per filtrar esdeveniments gratuïts (price = 0)', () => {
      const { filter } = parseEventQuery({ price: 'free' }, NOW);
      expect(filter.price).toBe(0);
    });

    it('accepta price=paid per filtrar esdeveniments de pagament (price > 0)', () => {
      const { filter } = parseEventQuery({ price: 'paid' }, NOW);
      expect(filter.price).toEqual({ $gt: 0 });
    });

    it('és insensible a majúscules i ignora espais al voltant', () => {
      expect(parseEventQuery({ price: 'FREE' }, NOW).filter.price).toBe(0);
      expect(parseEventQuery({ price: ' Free ' }, NOW).filter.price).toBe(0);
      expect(parseEventQuery({ price: 'PAID' }, NOW).filter.price).toEqual({ $gt: 0 });
      expect(parseEventQuery({ price: ' paid ' }, NOW).filter.price).toEqual({ $gt: 0 });
    });

    it('rebutja valors no vàlids amb QueryError', () => {
      const invalidValues = ['gratis', 'gratuït', '0', '10', '', ' ', 'unknown', true, null, ['free'], ['free', 'paid']];
      for (const val of invalidValues) {
        expect(() => parseEventQuery({ price: val }, NOW)).toThrow(QueryError);
        expect(() => parseEventQuery({ price: val }, NOW)).toThrow(
          'Paràmetre "price" invàlid (ha de ser "free" o "paid")',
        );
      }
    });

    it('es combina correctament amb altres filtres (categories, dates, text)', () => {
      const { filter } = parseEventQuery({ price: 'free', category: 'Música', q: 'jazz' }, NOW);
      expect(filter.price).toBe(0);
      expect(filter.categories).toEqual({ $in: ['Música'] });
      expect(filter.$or).toBeDefined();
    });

    it('es transmet a parseSearchQuery i parseNearbyQuery', () => {
      const search = parseSearchQuery({ q: 'jazz', price: 'free' }, NOW);
      expect(search.filter.price).toBe(0);

      const nearby = parseNearbyQuery({ lat: '41.38', lng: '2.17', price: 'paid' }, NOW);
      expect(nearby.filter.price).toEqual({ $gt: 0 });
    });
  });

  it('escapa els caràcters especials de la cerca de text', () => {
    const r = parseEventQuery({ q: 'a.b' }, NOW);
    const rx = r.filter.$or[0].title;
    expect(rx.test('a.b')).toBe(true);
    expect(rx.test('axb')).toBe(false);
  });

  it.each(['es', 'en'])('afegeix el títol traduït en %s sense alterar la resta de la consulta', (language) => {
    const query = { q: 'musica.b', category: 'Música', page: '2', limit: '5' };
    const original = parseEventQuery(query, NOW);
    const result = parseEventQuery(query, NOW, { language });
    const rx = original.filter.$or[0].title;
    expect(result).toEqual({
      ...original,
      filter: { ...original.filter, $or: [...original.filter.$or, { [`translations.${language}.title.text`]: rx }] },
    });
    const translated = result.filter.$or[4][`translations.${language}.title.text`];
    expect(translated.test('MUSICA.B')).toBe(true);
    expect(translated.test('música.b')).toBe(false);
    expect(translated.test('musicaXb')).toBe(false);
  });

  it.each(['ca', null, undefined])('manté el filtre original amb idioma %s', (language) => {
    const query = { q: 'jazz', tag: 'Concerts', page: '2' };
    const result = parseEventQuery(query, NOW, { language });
    expect(result).toEqual(parseEventQuery(query, NOW));
    expect(result.filter.$or).toEqual([{ title: /jazz/i }, { venue: /jazz/i }, { municipality: /jazz/i }, { tags: /jazz/i }]);
  });

  it('limita el límit màxim a 100 i calcula el skip', () => {
    const r = parseEventQuery({ limit: '500', page: '3' }, NOW);
    expect(r.limit).toBe(100);
    expect(r.skip).toBe(200);
  });
});

describe('accentInsensitiveRegex', () => {
  it('ignora majúscules i accents en ambdós sentits', () => {
    expect(accentInsensitiveRegex('musica').test('Música clàssica')).toBe(true);
    expect(accentInsensitiveRegex('MÚSICA').test('musica')).toBe(true);
    expect(accentInsensitiveRegex('classica').test('Música clàssica')).toBe(true);
    expect(accentInsensitiveRegex('clàssica').test('classica')).toBe(true);
    expect(accentInsensitiveRegex('comedia').test('Comèdia')).toBe(true);
    expect(accentInsensitiveRegex('mercat').test('Mercat de Mercè')).toBe(true);
  });

  it('tracta la ç i la ñ com a c i n', () => {
    expect(accentInsensitiveRegex('mercè').test('Mercè')).toBe(true);
    expect(accentInsensitiveRegex('merce').test('Mercè')).toBe(true);
    expect(accentInsensitiveRegex('cancion').test('Canción')).toBe(true);
    expect(accentInsensitiveRegex('espana').test('España')).toBe(true);
    expect(accentInsensitiveRegex('Terrassa').test('Tèrrassa')).toBe(true);
  });

  it('cerca coincidències parcials però no inventa lletres', () => {
    expect(accentInsensitiveRegex('conc').test('Concert de jazz')).toBe(true);
    expect(accentInsensitiveRegex('jazz').test('Concert de música')).toBe(false);
  });

  it('escapa els caràcters especials: mai s\'interpreten com a regex', () => {
    const rx = accentInsensitiveRegex('a.b');
    expect(rx.test('a.b')).toBe(true);
    expect(rx.test('axb')).toBe(false);
    expect(() => accentInsensitiveRegex('(((')).not.toThrow();
    expect(accentInsensitiveRegex('c++').test('Curs de C++')).toBe(true);
    expect(accentInsensitiveRegex('\\d').test('a\\d')).toBe(true);
    expect(accentInsensitiveRegex('\\d').test('5')).toBe(false);
  });
});

describe('parseSearchQuery', () => {
  const matches = (filter, doc) =>
    filter.$and.every((cond) =>
      cond.$or.some((c) => {
        const [field, rx] = Object.entries(c)[0];
        const value = doc[field];
        return Array.isArray(value) ? value.some((v) => rx.test(v)) : rx.test(value ?? '');
      }),
    );

  it('exigeix q (absent, buit o només espais)', () => {
    expect(() => parseSearchQuery({}, NOW)).toThrow(QueryError);
    expect(() => parseSearchQuery({ q: '' }, NOW)).toThrow(QueryError);
    expect(() => parseSearchQuery({ q: '   ' }, NOW)).toThrow(QueryError);
    expect(() => parseSearchQuery({ q: { a: 'b' } }, NOW)).toThrow(QueryError);
  });

  it('rebutja un q massa llarg', () => {
    expect(() => parseSearchQuery({ q: 'a'.repeat(101) }, NOW)).toThrow(QueryError);
    expect(() => parseSearchQuery({ q: 'a'.repeat(100) }, NOW)).not.toThrow();
  });

  it('cerca només al títol i a les etiquetes (no a lloc ni municipi)', () => {
    const { filter } = parseSearchQuery({ q: 'jazz' }, NOW);
    const fields = filter.$and.flatMap((c) => c.$or.flatMap((x) => Object.keys(x)));
    expect(new Set(fields)).toEqual(new Set(['title', 'tags']));
    expect(filter.$or).toBeUndefined(); // the $or of GET /events (with venue and municipality) is not mixed in
  });

  it.each(['es', 'en'])('afegeix el títol traduït en %s a cada paraula sense alterar la resta', (language) => {
    const query = { q: 'musica a.b', category: 'Música', page: '2', limit: '5' };
    const original = parseSearchQuery(query, NOW);
    const result = parseSearchQuery(query, NOW, { language });
    expect(result).toEqual({
      ...original,
      filter: { ...original.filter, $and: original.filter.$and.map(({ $or }) => ({
        $or: [...$or, { [`translations.${language}.title.text`]: $or[0].title }],
      })) },
    });
    const translated = result.filter.$and.map(({ $or }) => $or[2][`translations.${language}.title.text`]);
    expect(translated[0].test('MÚSICA')).toBe(true);
    expect(translated[1].test('a.b')).toBe(true);
    expect(translated[1].test('axb')).toBe(false);
  });

  it.each(['ca', null, undefined])('manté el filtre original amb idioma %s', (language) => {
    const query = { q: 'jazz blues', tag: 'Concerts', page: '2' };
    const result = parseSearchQuery(query, NOW, { language });
    expect(result).toEqual(parseSearchQuery(query, NOW));
    expect(result.filter.$and).toEqual([
      { $or: [{ title: accentInsensitiveRegex('jazz') }, { tags: accentInsensitiveRegex('jazz') }] },
      { $or: [{ title: accentInsensitiveRegex('blues') }, { tags: accentInsensitiveRegex('blues') }] },
    ]);
  });

  it('troba per títol o per etiqueta, sense accents ni majúscules', () => {
    const { filter } = parseSearchQuery({ q: 'musica' }, NOW);
    expect(matches(filter, { title: 'Festival de Música', tags: [] })).toBe(true);
    expect(matches(filter, { title: 'Nit de festa', tags: ['Música clàssica'] })).toBe(true);
    expect(matches(filter, { title: 'Nit de festa', tags: ['Teatre'] })).toBe(false);
  });

  it('cada paraula ha de coincidir (en qualsevol ordre, entre títol i etiquetes)', () => {
    const { filter } = parseSearchQuery({ q: '  infantil   teatre ' }, NOW);
    expect(filter.$and).toHaveLength(2);
    expect(matches(filter, { title: '30 elefants sota un paraigua', tags: ['Teatre', 'Infantil'] })).toBe(true);
    expect(matches(filter, { title: 'Teatre grec', tags: ['Arts'] })).toBe(false);
  });

  it('limita el nombre de paraules', () => {
    const { filter } = parseSearchQuery({ q: 'a b c d e f g h i j' }, NOW);
    expect(filter.$and).toHaveLength(8);
  });

  it('accepta q repetit (?q=a&q=b) i el tracta com a dues paraules', () => {
    expect(parseSearchQuery({ q: ['jazz', 'barcelona'] }, NOW).filter.$and).toHaveLength(2);
  });

  it('manté els filtres, la paginació i el "no han acabat" de GET /events', () => {
    const r = parseSearchQuery({ q: 'jazz', category: 'Música', page: '2', limit: '10', lat: '41.38', lng: '2.17' }, NOW);
    expect(r.filter.endDate.$gte).toEqual(NOW);
    expect(r.filter.categories).toEqual({ $in: ['Música'] });
    expect(r.geo).toEqual({ lat: 41.38, lng: 2.17, maxDistance: null });
    expect(r.page).toBe(2);
    expect(r.limit).toBe(10);
    expect(r.skip).toBe(10);
    expect(r.q).toBe('jazz');
  });
});

describe('parseNearbyQuery', () => {
  it('exigeix lat i lng', () => {
    expect(() => parseNearbyQuery({}, NOW)).toThrow(QueryError);
    expect(() => parseNearbyQuery({ lat: '41.38' }, NOW)).toThrow(QueryError);
    expect(() => parseNearbyQuery({ lng: '2.17' }, NOW)).toThrow(QueryError);
  });

  it('usa el radi per defecte quan no s\'envia radiusKm', () => {
    const r = parseNearbyQuery({ lat: '41.38', lng: '2.17' }, NOW);
    expect(r.geo).toEqual({ lat: 41.38, lng: 2.17, maxDistance: DEFAULT_NEARBY_RADIUS_KM * 1000 });
  });

  it('respecta radiusKm si s\'envia', () => {
    const r = parseNearbyQuery({ lat: '41.38', lng: '2.17', radiusKm: '3' }, NOW);
    expect(r.geo.maxDistance).toBe(3000);
  });

  describe('límit per a zones denses (#116)', () => {
    const at = { lat: '41.38', lng: '2.17' };

    it('manté el límit per defecte de 20', () => {
      expect(parseNearbyQuery(at, NOW).limit).toBe(20);
    });

    it('admet el límit que demana el mapa (250), per sobre del màxim general', () => {
      const r = parseNearbyQuery({ ...at, limit: '250' }, NOW);
      expect(r.limit).toBe(250);
      expect(r.skip).toBe(0);
    });

    it(`limita el límit a ${MAX_NEARBY_LIMIT} i continua paginant`, () => {
      expect(parseNearbyQuery({ ...at, limit: '5000' }, NOW).limit).toBe(MAX_NEARBY_LIMIT);
      expect(parseNearbyQuery({ ...at, limit: '500', page: '2' }, NOW).skip).toBe(500);
    });

    it('no canvia el màxim de 100 de GET /events ni de la cerca', () => {
      expect(parseEventQuery({ ...at, limit: '250' }, NOW).limit).toBe(100);
      expect(parseSearchQuery({ q: 'jazz', limit: '250' }, NOW).limit).toBe(100);
    });

    it('rebutja un límit no vàlid', () => {
      for (const limit of ['0', '-5', 'molts', '2.5']) {
        expect(() => parseNearbyQuery({ ...at, limit }, NOW)).toThrow(QueryError);
      }
    });
  });

  it('valida coordenades i radi com GET /events', () => {
    expect(() => parseNearbyQuery({ lat: '99', lng: '2' }, NOW)).toThrow(QueryError);
    expect(() => parseNearbyQuery({ lat: '41', lng: '2', radiusKm: '0' }, NOW)).toThrow(QueryError);
  });

  it('manté filtres i paginació', () => {
    const r = parseNearbyQuery({ lat: '41.38', lng: '2.17', category: 'Música', page: '2', limit: '5' }, NOW);
    expect(r.filter.categories).toEqual({ $in: ['Música'] });
    expect(r.page).toBe(2);
    expect(r.skip).toBe(5);
  });
});
