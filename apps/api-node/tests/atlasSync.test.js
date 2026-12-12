import fs from 'node:fs';
import { jest } from '@jest/globals';
import { EVENT_CATEGORIES } from '../src/domain/eventCategories.js';
import { fakeContext, loadTrigger } from './atlasLoader.js';

const T = loadTrigger(undefined);
// Els errors de la ingesta (#280) van a console.error: es comproven als tests que en depenen.
beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { console.error.mockRestore?.(); });
const plain = (value) => JSON.parse(JSON.stringify(value)); // Date -> ISO string

const item = (n, extra = {}) => ({
  codi: `C${n}`, denominaci: `Esdeveniment ${n}`, latitud: '41.38', longitud: '2.17',
  data_inici: '2026-11-02T00:00:00.000', ...extra,
});

describe('trigger d\'Atlas: casos "golden"', () => {
  // Cada cas és un element cru de Socrata amb la sortida que donava el pipeline antic
  // (trigger + python-service/app/ingest). Si canvieu la normalització a propòsit, regenereu-los.
  const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/atlas-golden.json', import.meta.url), 'utf8'));

  it.each(golden.map((c) => [c.name, c]))('%s', (_name, c) => {
    const got = T.normalizeItem(c.item);
    expect(got.doc ? { doc: plain(got.doc) } : got).toEqual(c.expected);
  });
});

describe('trigger d\'Atlas: neteja de textos, preus i coordenades abans de desar (#282)', () => {
  it('unifica la codificació Unicode (NFC) perquè les cerques trobin el mateix text', () => {
    const decomposed = 'Exposicio\u0301 de cera\u0300mica';
    expect(T.cleanText(decomposed)).toBe('Exposició de ceràmica');
    expect(T.normalizeItem(item(1, { denominaci: decomposed })).doc.title).toBe('Exposició de ceràmica');
  });

  it('elimina els caràcters invisibles i converteix els espais especials en espais normals', () => {
    expect(T.cleanText('\ufeffCon\u200bcert\u00ad de\u0007 Nadal')).toBe('Concert de Nadal');
    expect(T.cleanText('Sant\u00a0Cugat\u202fdel\u2009Vallès')).toBe('Sant Cugat del Vallès');
    expect(T.cleanText('Sant&nbsp;Cugat')).toBe('Sant Cugat');
  });

  it('normalitza els salts de línia sense espais als extrems de cada línia', () => {
    expect(T.cleanText('Línia 1 \r\n  Línia 2\r\r\n\n\nLínia 3  ')).toBe('Línia 1\nLínia 2\n\nLínia 3');
  });

  it.each([
    ['Preu: 1.200 €', 1200], ['1.200,50 €', 1200.5], ['Entrada: 12.50 €', 12.5], ['€ 1.500', 1500],
    ['Preu: 12,555 €', 12.56], ['Preu: 21.200 €', 21200],
  ])('parsePrice(%j) = %j (separador de milers i cèntims)', (text, expected) => {
    expect(T.parsePrice(text, 'No')).toBe(expected);
  });

  it('accepta coordenades amb coma decimal i les arrodoneix a 6 decimals', () => {
    const { doc } = T.normalizeItem(item(1, { latitud: '41,3851234', longitud: ' 2,1734035 ' }));
    expect(doc.location.coordinates).toEqual([2.173404, 41.385123]);
  });

  it('corregeix la latitud i la longitud invertides', () => {
    const { doc } = T.normalizeItem(item(1, { latitud: '2.1734', longitud: '41.3851' }));
    expect(doc.location.coordinates).toEqual([2.1734, 41.3851]);
  });

  it.each([['41.38abc', '2.17'], ['', '2.17'], ['  ', '2.17'], ['41.38', null], ['41.38', '2.17.5']])(
    'descarta coordenades que no són un número (%j, %j)',
    (latitud, longitud) => {
      expect(T.normalizeItem(item(1, { latitud, longitud }))).toEqual({ skip: 'sense_coordenades' });
    },
  );

  it('una coordenada fora de Catalunya, encara que s\'inverteixi, es continua descartant', () => {
    expect(T.normalizeItem(item(1, { latitud: '48.85', longitud: '2.35' }))).toEqual({ skip: 'fora_de_catalunya' });
  });

  it.each([
    ['  Info@Museu.CAT ', 'info@museu.cat'], ['mailto:info@museu.cat', 'info@museu.cat'],
    ['info@museu.cat; reserves@museu.cat', 'info@museu.cat'], ['no és un correu', ''], ['info@museu', ''],
    [undefined, ''],
  ])('normalitza el correu %j -> %j', (email, expected) => {
    expect(T.normalizeItem(item(1, { email })).doc.email).toBe(expected);
  });

  it('neteja el municipi i la comarca en text pla', () => {
    const { doc } = T.normalizeItem(item(1, { municipi: '  Sant&nbsp;Cugat  del Vallès ', comarca: 'Vallès\u200b Occidental' }));
    expect(doc.municipality).toBe('Sant Cugat del Vallès');
    expect(doc.comarca).toBe('Vallès Occidental');
  });

  it('no repeteix etiquetes que només canvien de majúscules o espais', () => {
    const { doc } = T.normalizeItem(item(1, { tags_categor_es: 'Teatre, teatre ,agenda:categories/teatre,Infantil' }));
    expect(doc.tags).toEqual(['Teatre', 'Infantil']);
  });
});

describe('trigger d\'Atlas: descart de registres invàlids (#283)', () => {
  const at = (lat, lon, extra = {}) => T.normalizeItem(item(1, { latitud: String(lat), longitud: String(lon), ...extra }));
  const GIRONA = { comarca: 'agenda:ubicacions/girona/cerdanya' };

  it.each([['   '], [null], [undefined]])('sense codi (%j): es descarta', (codi) => {
    expect(T.normalizeItem(item(1, { codi }))).toEqual({ skip: 'sense_codi' });
  });

  it.each([['2026 0430004'], ['20260430004;1'], ['codi/amb/barres'], ['x'.repeat(65)]])(
    'un codi que no pot ser la clau de l\'upsert (%j) es descarta',
    (codi) => {
      expect(T.normalizeItem(item(1, { codi }))).toEqual({ skip: 'codi_invalid' });
    },
  );

  it('accepta els codis oficials i els trims', () => {
    expect(T.normalizeItem(item(1, { codi: ' 2026043000411 ' })).doc.code).toBe('2026043000411');
    expect(T.normalizeItem(item(1, { codi: 'agenda_2026-04' })).doc.code).toBe('agenda_2026-04');
  });

  it.each([
    ['Ceret (Catalunya Nord)', 42.4859, 2.7485], ['Perpinyà', 42.6987, 2.8956], ['Andorra la Vella', 42.5078, 1.5211],
    ['Fraga (Franja)', 41.5206, 0.3497], ['Mequinensa', 41.3723, 0.3015], ['Vinaròs', 40.4705, 0.4754],
    ['Ciutadella (Menorca)', 40.0014, 3.8361], ['Narbona', 43.1275, 2.8987],
  ])('sense comarca, %s queda fora de Catalunya', (_name, lat, lon) => {
    expect(at(lat, lon)).toEqual({ skip: 'fora_de_catalunya' });
  });

  it.each([
    ['Barcelona', 41.3870, 2.1700], ['Puigcerdà', 42.4317, 1.9281], ['Portbou', 42.4262, 3.1594],
    ['la Jonquera', 42.4189, 2.8742], ['Alcanar', 40.5434, 0.4810], ['Vielha', 42.7010, 0.7960],
    ['Arnes', 40.9110, 0.2620], ['la Seu d\'Urgell', 42.3580, 1.4610], ['Cap de Creus', 42.3190, 3.3170],
  ])('sense comarca, %s és dins de Catalunya', (_name, lat, lon) => {
    expect(at(lat, lon).doc).toBeDefined();
  });

  it('una província catalana de la font es respecta encara que el punt sigui fora del contorn (Llívia)', () => {
    const { doc } = at(42.4650, 1.9800, GIRONA);
    expect(doc.comarca).toBe('Cerdanya');
    expect(doc.location.coordinates).toEqual([1.98, 42.465]);
  });

  it('la província també es llegeix del municipi si no hi ha comarca', () => {
    expect(at(42.4650, 1.9800, { municipi: 'agenda:ubicacions/girona/cerdanya/llivia' }).doc).toBeDefined();
  });

  it('"fora-de-catalunya" a la font es descarta encara que les coordenades siguin de Barcelona', () => {
    expect(at(41.3870, 2.1700, { comarca: 'agenda:ubicacions/fora-de-catalunya/altres' }))
      .toEqual({ skip: 'fora_de_catalunya' });
  });

  it('amb província catalana, un punt fora del marge ajustat es desa sense location', () => {
    const { doc } = at(43.2, 2.0, GIRONA);
    expect(doc).toBeDefined();
    expect(doc).not.toHaveProperty('location');
  });

  it.each([['0203-06-10T00:00:00.000'], ['1999-12-31T00:00:00.000'], ['9999-09-09T00:00:00.000'], ['2101-01-01T00:00:00.000']])(
    'una data d\'inici impossible (%s) es descarta',
    (dataInici) => {
      expect(T.normalizeItem(item(1, { data_inici: dataInici }))).toEqual({ skip: 'data_inici_incoherent' });
    },
  );

  it('una data de fi anterior a la d\'inici es descarta', () => {
    expect(T.normalizeItem(item(1, { data_inici: '2026-08-15T00:00:00.000', data_fi: '2026-08-07T00:00:00.000' })))
      .toEqual({ skip: 'data_fi_anterior_a_inici' });
  });

  it('les dates coherents es mantenen: mateix dia, sense data de fi o data de fi il·legible', () => {
    for (const dataFi of ['2026-11-02T00:00:00.000', undefined, 'no és una data']) {
      const { doc } = T.normalizeItem(item(1, { data_inici: '2026-11-02T00:00:00.000', data_fi: dataFi }));
      expect(doc.startDate.toISOString()).toBe('2026-11-01T23:00:00.000Z');
      expect(doc.endDate.toISOString()).toBe('2026-11-02T22:59:59.000Z');
    }
    expect(T.normalizeItem(item(1, { data_inici: '2000-01-01T00:00:00.000' })).doc).toBeDefined();
  });

  it('una exposició de més de 3 anys no es descarta: la fi es queda a l\'inici, com abans', () => {
    const { doc } = T.normalizeItem(item(1, { data_inici: '2018-06-16T00:00:00.000', data_fi: '2022-12-31T00:00:00.000' }));
    expect(doc.endDate.toISOString()).toBe('2018-06-16T21:59:59.000Z');
  });

  it('la sincronització compta i registra els descartats per motiu, i no els desa', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const { context, calls } = fakeContext([[
      item(1), item(2, { codi: 'amb espai' }), item(3, { latitud: '42.4859', longitud: '2.7485' }),
      item(4, { data_inici: '0203-06-10T00:00:00.000' }), item(5, { data_fi: '2026-10-01T00:00:00.000' }),
    ]]);
    const result = await loadTrigger(context).run();

    expect(result.saltats).toEqual({
      codi_invalid: 1, fora_de_catalunya: 1, data_inici_incoherent: 1, data_fi_anterior_a_inici: 1,
    });
    expect(calls.bulk[0].operations.map((op) => op.updateOne.filter.code)).toEqual(['C1']);
    expect(log.mock.calls.flat().join(' ')).toMatch(/Resum de la ingesta: .*"descartats":\{"codi_invalid":1,/);
    log.mockRestore();
  });
});

describe('trigger d\'Atlas: normalització', () => {
  it('EVENT_CATEGORIES coincideix amb el que serveix l\'API', () => {
    expect(T.EVENT_CATEGORIES).toEqual(EVENT_CATEGORIES);
  });

  it('el document té EXACTAMENT els camps del model Event (i cap de l\'esquema cru)', () => {
    const { doc } = T.normalizeItem(item(1, { entrades: 'Preu: 3 €' }));
    expect(Object.keys(doc).sort()).toEqual([
      'address', 'categories', 'code', 'comarca', 'description', 'email', 'endDate', 'images', 'location',
      'municipality', 'phone', 'price', 'schedule', 'source', 'startDate', 'tags', 'title', 'url', 'venue',
    ]);
    expect(doc.startDate).toBeInstanceOf(Date);
    expect(doc.endDate).toBeInstanceOf(Date);
    for (const raw of ['codiGencat', 'titol', 'dataInici', 'localitzacio', 'etiquetes', 'entrades']) {
      expect(doc).not.toHaveProperty(raw);
    }
  });

  it('les dates sense zona són hora de Barcelona (hivern i estiu)', () => {
    expect(new Date(T.parseDate('2026-01-10T10:00:00.000')).toISOString()).toBe('2026-01-10T09:00:00.000Z'); // CET
    expect(new Date(T.parseDate('2026-07-10T10:00:00.000')).toISOString()).toBe('2026-07-10T08:00:00.000Z'); // CEST
  });

  it('rebutja dates impossibles o que no són dates', () => {
    expect(T.parseDate('2026-02-31T10:00:00.000')).toBeNull();
    expect(T.parseDate('no és una data')).toBeNull();
    expect(T.parseDate('')).toBeNull();
    expect(T.parseDate(null)).toBeNull();
  });

  it('una data amb zona explícita es respecta', () => {
    expect(new Date(T.parseDate('2026-07-10T10:00:00Z')).toISOString()).toBe('2026-07-10T10:00:00.000Z');
  });

  it.each([
    ['A les 18 h', 18], ['21.30 h', 21], ['A partir de les 18.30 h', 18],
    ['20 h Durada aproximada: 1 hora i 30 minuts.', 20],
    ['Dimarts: de 16 a 20 h De dimecres a dissabtes: d\'11 a 22 h', null], ['1 hora de durada', null], ['', null], [null, null],
  ])('hourFromSchedule(%j) = %j', (text, expected) => {
    expect(T.hourFromSchedule(text)).toBe(expected);
  });

  it.each([
    ['Consultar condicions', 'Sí', 0], ['Consultar condicions', 'No', null], ['Preu: 3 €', 'No', 3],
    ['Els concerts són d\'accés gratuït.', 'No', 0], ['12,50 €', undefined, 12.5], ['', 'No', null],
    [undefined, undefined, null], ['Reserva al 938 123 456', 'No', null], ['Entrades a partir de les 18 h', 'No', null],
    ['Aforament limitat a 50 persones', 'No', null], ['5 euros', 'No', 5], ['Preu: € 7,50', 'No', 7.5],
  ])('parsePrice(%j, %j) = %j', (text, free, expected) => {
    expect(T.parsePrice(text, free)).toBe(expected);
  });

  it('categoritza igual que abans', () => {
    expect(T.categorize('agenda:categories/teatre')).toEqual(['Teatre']);
    expect(T.categorize('res', '', 22)).toContain('Nit');
    expect(T.categorize('res', '', null)).toEqual([]);
    expect(T.categorize('Frame Film Festival')).toEqual(['Arts']);
    expect(T.categorize('Circuit de curses')).toEqual([]); // "circ$" és paraula exacta
    expect(T.categorize('Josafat', 'Una sola menció de concert.')).toEqual([]);
    expect(T.categorize('Josafat', 'Un concert de jazz i música en directe.')).toEqual(['Música']);
  });

  it('municipi, comarca i etiquetes a partir dels slugs de l\'agenda', () => {
    expect(T.parsePlace('agenda:ubicacions/barcelona/barcelones/barcelona', 'agenda:ubicacions/barcelona/barcelones')).toEqual(['Barcelona', 'Barcelonès']);
    expect(T.parsePlace('Girona', 'Gironès')).toEqual(['Girona', 'Gironès']);
    expect(T.parsePlace(null, null)).toEqual(['', '']);
    expect(T.slugToLabel('vilafranca-del-penedes')).toBe('Vilafranca del Penedes');
    expect(T.slugToLabel('l-hospitalet-de-llobregat')).toBe('L\'Hospitalet de Llobregat');
  });

  it('imatges: relatives al host bo, i el host antic es reescriu', () => {
    expect(T.parseImages('/content/dam/a.jpg,https://cultura.gencat.cat/content/dam/b.jpg')).toEqual([
      'https://agenda.cultura.gencat.cat/content/dam/a.jpg',
      'https://agenda.cultura.gencat.cat/content/dam/b.jpg',
    ]);
  });

  it('url: ignora el cercador de l\'agenda', () => {
    expect(T.pickEventUrl('https://a.cat/x,https://b.cat')).toBe('https://a.cat/x');
    expect(T.pickEventUrl('https://agenda.cultura.gencat.cat')).toBe('');
  });

  it('un camp url de Socrata de tipus objecte {url} també funciona', () => {
    const { doc } = T.normalizeItem(item(1, { url: { url: 'https://exemple.cat/x' } }));
    expect(doc.url).toBe('https://exemple.cat/x');
  });

  it('descodifica la taxonomia dels enllaços del cercador i ignora el que no és vàlid', () => {
    const search =
      'https://agenda.cultura.gencat.cat/content/agenda/ca/results.html?c=eyJrZXl3b3JkcyI6IiIsImRhdGFPcHRpb24iOiIiLCJkYXRhRGVzZGUiOiIiLCJkYXRhRmluc2EiOiIiLCJlc3BhaSI6IiIsInBvYmxhY2lvIjoiIiwiYW1iaXRzIjpbImFnZW5kYTphbWJpdHMvbXVzaWNhIl0sImNhdGVnb3JpZXMiOlsiYWdlbmRhOmNhdGVnb3JpZXMvZmVzdGl2YWxzLWktbW9zdHJlcyJdfQ__&page=0';
    expect(T.gencatTaxonomy(search)).toEqual(['musica', 'festivals i mostres']);
    expect(T.gencatTaxonomy('https://example.cat/?c=%%%')).toEqual([]);
    expect(T.gencatTaxonomy(null)).toEqual([]);
  });

  it('cleanText treu HTML i desfà entitats', () => {
    expect(T.cleanText('<p>Hola</p><br/>m&eacute;s &amp; &#233; &#x41;')).toBe('Hola\n\nmés & é A');
    expect(T.cleanText(null)).toBe('');
  });

  it('buildOperation: upsert per code, timestamps de Mongoose i $unset dels opcionals que falten', () => {
    const now = new Date('2026-10-21T04:00:00Z');
    const { doc } = T.normalizeItem(item(1));
    const noOpt = { ...doc };
    delete noOpt.location;
    delete noOpt.price;
    const op = T.buildOperation(noOpt, now).updateOne;
    expect(op.filter).toEqual({ code: 'C1' });
    expect(op.upsert).toBe(true);
    expect(op.update.$set.updatedAt).toEqual(now);
    expect(op.update.$setOnInsert).toEqual({ createdAt: now });
    expect(op.update.$set).not.toHaveProperty('createdAt');
    expect(Object.keys(op.update.$unset).sort()).toEqual(['location', 'price']);
  });
});

describe('trigger d\'Atlas: execució completa (exports)', () => {
  const rawPage = (n, from = 0) => Array.from({ length: n }, (_, i) => item(from + i));

  beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {})); // el trigger escriu logs
  afterEach(() => jest.restoreAllMocks());

  it('escriu NOMÉS a Caliu.esdeveniments', async () => {
    const { context, calls } = fakeContext([rawPage(3)]);
    const result = await loadTrigger(context).run();

    expect(result.status).toBe('success');
    expect(calls.dbs).toEqual(['Caliu']);
    expect(calls.collections.sort()).toEqual(['esdeveniments', 'estatSincronitzacio']); // dades + estat de la ingesta
    expect(calls.bulk).toHaveLength(1);
    expect(calls.collections).not.toContain('events');
  });

  it('pagina fins a la pàgina incompleta i escriu en lots', async () => {
    const { context, calls } = fakeContext([rawPage(1000), rawPage(5, 1000)]);
    const result = await loadTrigger(context).run();

    expect(calls.urls).toHaveLength(2);
    expect(decodeURIComponent(calls.urls[0])).toContain('$offset=0');
    expect(decodeURIComponent(calls.urls[1])).toContain('$offset=1000');
    expect(decodeURIComponent(calls.urls[0])).toContain('$order=data_inici ASC, codi ASC'); // desempat estable
    expect(result).toMatchObject({ llegits: 1005, esdeveniments_processats: 1005, nous_inserits: 1005, saltats: {} });
    expect(calls.bulk.map((b) => b.operations.length)).toEqual([500, 500, 5]);
    expect(calls.bulk.every((b) => b.options.ordered === false)).toBe(true);
  });

  it('el filtre inclou tot l\'últim dia de la finestra', async () => {
    const { context, calls } = fakeContext([[]]);
    await loadTrigger(context).run();

    const where = decodeURIComponent(calls.urls[0].split('$where=')[1]);
    expect(where).toMatch(/^data_fi>='\d{4}-\d{2}-\d{2}' and data_fi<='\d{4}-\d{2}-\d{2}' and data_inici<='\d{4}-\d{2}-\d{2}T23:59:59'$/);
  });

  it('compta els saltats, desduplica per codi (l\'últim guanya) i no escriu res si no hi ha vàlids', async () => {
    const { context, calls } = fakeContext([[
      item(1), item(1, { denominaci: 'Nou títol' }), item(2, { codi: '' }), item(3, { latitud: '48.85' }),
      item(4, { latitud: 'x' }), item(5, { data_inici: '' }),
    ]]);
    const result = await loadTrigger(context).run();

    expect(result.saltats).toEqual({
      codi_duplicat: 1, sense_codi: 1, fora_de_catalunya: 1, sense_coordenades: 1, sense_data_inici: 1,
    });
    const [{ operations }] = calls.bulk;
    expect(operations).toHaveLength(1);
    expect(operations[0].updateOne.update.$set.title).toBe('Nou títol');

    const empty = fakeContext([[item(9, { codi: '' })]]);
    expect(await loadTrigger(empty.context).run()).toMatchObject({ status: 'no_data' });
    expect(empty.calls.bulk).toHaveLength(0);
  });

  it('si l\'API de la Generalitat falla, llança l\'error, no escriu res (ni parcialment) i no reintenta fins demà', async () => {
    const { context, calls } = fakeContext([rawPage(1000), []], { statuses: [200, 500] });
    await expect(loadTrigger(context).run()).rejects.toThrow(/500/);
    expect(calls.bulk).toHaveLength(0);
    expect(calls.state).toMatchObject({ status: 'failed', attempts: 1, nextRetryAt: null });
    expect(calls.state.lastError).toMatch(/500/);
  });

  it('un element estrany no tomba tota la sincronització', async () => {
    const { context, calls } = fakeContext([[item(1), null, item(2)]]);
    const result = await loadTrigger(context).run();
    expect(result.esdeveniments_processats).toBe(2);
    expect(result.saltats).toEqual({ error_inesperat: 1 });
    expect(calls.bulk).toHaveLength(1);
  });
});

describe('trigger d\'Atlas: reintents si l\'API de la Generalitat està saturada (#278)', () => {
  const at = (hhmmss, day = '2026-12-02') => new Date(`${day}T${hhmmss}Z`);
  const rawPage = (n) => Array.from({ length: n }, (_, i) => item(i));
  // La petició i els 3 reintents de dins l'execució (#279) fallen: llavors entra la reprogramació.
  const exhausted = (status) => Array(4).fill(status);
  // Les esperes dels reintents (#279) passen amb el rellotge simulat, sense esperar de debò.
  const settle = async (promise) => {
    const outcome = promise.then((result) => ({ result }), (error) => ({ error }));
    await jest.runAllTimersAsync();
    const { result, error } = await outcome;
    if (error) throw error;
    return result;
  };
  const run = async (when, pages, options, args) => {
    jest.setSystemTime(when);
    const fake = fakeContext(pages, options);
    const result = await settle(loadTrigger(fake.context).run(args));
    return { result, calls: fake.calls };
  };

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([429, 502, 503, 504])('un %i després dels 3 reintents reprograma la ingesta 30 minuts més tard sense llançar error ni escriure res', async (status) => {
    const { result, calls } = await run(at('04:00:05'), [[]], { statuses: exhausted(status) });

    expect(result).toEqual({
      status: 'retry_scheduled', intents: 1, proper_intent: '2026-12-02T04:30:05.000Z', motiu: `L'API està saturada (${status})`,
    });
    expect(calls.bulk).toHaveLength(0);
    expect(calls.state).toMatchObject({
      _id: 'daily_agenda_sync', day: '2026-12-02', status: 'retry_scheduled', attempts: 1, nextRetryAt: at('04:30:05'),
    });
    expect(calls.stateWrites[0].options).toEqual({ upsert: true });
  });

  it('una connexió tallada o un temps esgotat també es reprograma', async () => {
    const { result } = await run(at('04:00:00'), [], { statuses: exhausted('throw') });
    expect(result).toMatchObject({ status: 'retry_scheduled', motiu: expect.stringMatching(/No s'ha pogut connectar.*timeout/) });
  });

  it('si la saturació arriba a mitja paginació, no es desa res', async () => {
    const { result, calls } = await run(at('04:00:00'), [rawPage(1000), []], { statuses: [200, ...exhausted(503)] });
    expect(result.status).toBe('retry_scheduled');
    expect(calls.urls).toHaveLength(5);
    expect(calls.bulk).toHaveLength(0);
  });

  it('abans de l\'hora del reintent, el cron no torna a cridar l\'API', async () => {
    const state = { _id: 'daily_agenda_sync', day: '2026-12-02', status: 'retry_scheduled', attempts: 1, nextRetryAt: at('05:30:00') };
    const { result, calls } = await run(at('05:00:00'), [rawPage(3)], { state });

    expect(result).toEqual({ status: 'waiting', proper_intent: '2026-12-02T05:30:00.000Z' });
    expect(calls.urls).toHaveLength(0);
    expect(calls.stateWrites).toHaveLength(0);
  });

  it('el reintent es fa al tick del cron encara que arribi uns segons abans de l\'hora calculada', async () => {
    const state = { _id: 'daily_agenda_sync', day: '2026-12-02', status: 'retry_scheduled', attempts: 1, nextRetryAt: at('04:30:05') };
    const { result, calls } = await run(at('04:30:00'), [rawPage(3)], { state });

    expect(result).toMatchObject({ status: 'success', intents: 2, esdeveniments_processats: 3 });
    expect(calls.bulk).toHaveLength(1);
    expect(calls.state).toMatchObject({ status: 'success', attempts: 2, nextRetryAt: null, lastError: null });
  });

  it('l\'espera es dobla a cada intent i es desisteix si el reintent sortiria de la franja de matinada', () => {
    expect(T.planRetry(1, at('04:00:00'), null)).toEqual(at('04:30:00'));
    expect(T.planRetry(2, at('04:30:00'), null)).toEqual(at('05:30:00'));
    expect(T.planRetry(3, at('05:30:00'), null)).toBeNull(); // 07:30 UTC ja no és hora vall
    expect(T.planRetry(1, at('06:30:00'), null)).toBeNull(); // 07:00 UTC: cap tick del cron no el faria
  });

  it('no programa cap reintent després de l\'últim tick del cron (06:30 UTC + el marge)', () => {
    // Retry-After de 2 h 10 min a les 04:30 -> 06:40: el cron ja no s'executa i quedaria pendent per sempre.
    expect(T.planRetry(2, at('04:30:00'), (2 * 60 + 10) * 60000)).toBeNull();
    // 06:35 encara entra: el tick de les 06:30 el fa gràcies al marge de 5 minuts.
    expect(T.planRetry(1, at('05:00:00'), (60 + 35) * 60000)).toEqual(at('06:35:00'));
    expect(T.skipReason({ day: '2026-12-02', status: 'retry_scheduled', nextRetryAt: at('06:35:00') }, at('06:30:00')))
      .toBeNull();
  });

  it('un Retry-After que cauria després de l\'últim tick desisteix i ho deixa als logs d\'Atlas', async () => {
    const state = { _id: 'daily_agenda_sync', day: '2026-12-02', status: 'retry_scheduled', attempts: 1, nextRetryAt: at('04:30:00') };
    jest.setSystemTime(at('04:30:00'));
    const fake = fakeContext([[]], { statuses: [429], headers: [{ 'Retry-After': ['7800'] }], state });
    await expect(loadTrigger(fake.context).run()).rejects.toThrow(/després de 2 intents; es tornarà a provar demà/);
    expect(fake.calls.state).toMatchObject({ status: 'gave_up', attempts: 2, nextRetryAt: null });
  });

  it('respecta el Retry-After de l\'API, amb un màxim de 3 hores', () => {
    expect(T.planRetry(1, at('04:00:00'), 3600 * 1000)).toEqual(at('05:00:00'));
    expect(T.planRetry(1, at('04:00:00'), 60 * 1000)).toEqual(at('04:30:00')); // mai menys que l'espera base
    expect(T.planRetry(1, at('00:00:00'), 24 * 3600 * 1000)).toEqual(at('03:00:00'));
  });

  it('llegeix el Retry-After en segons o com a data, sense distingir majúscules', async () => {
    expect(T.parseRetryAfterMs('120', 0)).toBe(120000);
    expect(T.parseRetryAfterMs('Wed, 02 Dec 2026 05:00:00 GMT', at('04:00:00').getTime())).toBe(3600000);
    expect(T.parseRetryAfterMs('demà', 0)).toBeNull();
    expect(T.parseRetryAfterMs(undefined, 0)).toBeNull();

    const { result } = await run(at('04:00:00'), [[]], { statuses: [429], headers: [{ 'retry-after': ['3600'] }] });
    expect(result.proper_intent).toBe('2026-12-02T05:00:00.000Z');
  });

  it('si l\'últim reintent de la franja també falla, llança l\'error i no ho torna a provar fins demà', async () => {
    const state = { _id: 'daily_agenda_sync', day: '2026-12-02', status: 'retry_scheduled', attempts: 2, nextRetryAt: at('05:30:00') };
    jest.setSystemTime(at('05:30:00'));
    const first = fakeContext([[]], { statuses: exhausted(503), state });
    await expect(settle(loadTrigger(first.context).run())).rejects.toThrow(/després de 3 intents; es tornarà a provar demà/);
    expect(first.calls.state).toMatchObject({ status: 'gave_up', attempts: 3, nextRetryAt: null });

    const { result, calls } = await run(at('06:00:00'), [rawPage(3)], { state: first.calls.state });
    expect(result).toEqual({ status: 'skipped', motiu: 'gave_up' });
    expect(calls.urls).toHaveLength(0);
  });

  it('un cop sincronitzat, la resta de ticks del dia no fan res; l\'endemà es torna a començar', async () => {
    const state = { _id: 'daily_agenda_sync', day: '2026-12-02', status: 'success', attempts: 2 };
    const same = await run(at('06:30:00'), [rawPage(3)], { state });
    expect(same.result).toEqual({ status: 'already_done' });
    expect(same.calls.urls).toHaveLength(0);

    const next = await run(at('04:00:00', '2026-12-03'), [rawPage(3)], { state });
    expect(next.result).toMatchObject({ status: 'success', intents: 1 });
    expect(next.calls.state).toMatchObject({ day: '2026-12-03', attempts: 1, status: 'success' });
  });

  it('un error no temporal del mateix dia tampoc es reintenta', async () => {
    const state = { _id: 'daily_agenda_sync', day: '2026-12-02', status: 'failed', attempts: 1 };
    const { result, calls } = await run(at('04:30:00'), [rawPage(3)], { state });
    expect(result).toEqual({ status: 'skipped', motiu: 'failed' });
    expect(calls.urls).toHaveLength(0);
  });

  it('una execució manual amb { force: true } sincronitza igualment', async () => {
    const state = { _id: 'daily_agenda_sync', day: '2026-12-02', status: 'gave_up', attempts: 3 };
    const { result, calls } = await run(at('12:00:00'), [rawPage(3)], { state }, { force: true });
    expect(result).toMatchObject({ status: 'success', intents: 4 });
    expect(calls.bulk).toHaveLength(1);
  });

  it('un estat amb una data de reintent no vàlida no bloqueja la ingesta', () => {
    const state = { day: '2026-12-02', status: 'retry_scheduled', nextRetryAt: 'x' };
    expect(T.skipReason(state, at('04:30:00'))).toBeNull();
  });
});

describe('trigger d\'Atlas: reintents amb espera creixent dins l\'execució (#279)', () => {
  const rawPage = (n) => Array.from({ length: n }, (_, i) => item(i));
  // Executa el trigger amb el rellotge simulat i registra les esperes que demana (sense esperar de debò).
  const run = async (pages, options) => {
    jest.setSystemTime(new Date('2026-12-02T04:00:00Z'));
    const timer = jest.spyOn(globalThis, 'setTimeout');
    timer.mockClear(); // si ja s'havia espiat en aquest test
    const fake = fakeContext(pages, options);
    const outcome = loadTrigger(fake.context).run().then((result) => ({ result }), (error) => ({ error }));
    await jest.runAllTimersAsync();
    return { ...(await outcome), waits: timer.mock.calls.map(([, ms]) => ms), calls: fake.calls };
  };
  let errors;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });
  const retryLogs = () => errors.mock.calls.map(([line]) => line);

  it('les esperes creixen: 2, 4 i 8 s, i com a màxim n\'hi ha 3', () => {
    expect(T.REQUEST_RETRY_DELAYS_MS).toEqual([2000, 4000, 8000]);
  });

  it.each([429, 502, 503, 504, 'throw'])('un error temporal (%s) es torna a provar al moment i la ingesta continua', async (status) => {
    const { result, waits, calls } = await run([rawPage(3)], { statuses: [status, 200] });

    expect(result).toMatchObject({ status: 'success', intents: 1, esdeveniments_processats: 3, reintents: 1 });
    expect(calls.urls).toHaveLength(2);
    expect(calls.urls[1]).toBe(calls.urls[0]); // la mateixa petició
    expect(waits).toEqual([2000]);
    expect(calls.bulk).toHaveLength(1);
    expect(calls.state).toMatchObject({ status: 'success', attempts: 1, lastError: null });
  });

  it('amb tres errors seguits espera 2, 4 i 8 s i al 3r reintent ja respon', async () => {
    const { result, waits, calls } = await run([rawPage(3)], { statuses: [503, 'throw', 502, 200] });

    expect(result).toMatchObject({ status: 'success', reintents: 3 });
    expect(waits).toEqual([2000, 4000, 8000]);
    expect(calls.urls).toHaveLength(4);
  });

  it('si el 3r reintent també falla, cancel·la la ingesta sense escriure res i la reprograma', async () => {
    const { result, waits, calls } = await run([rawPage(3)], { statuses: [503, 503, 503, 503, 200] });

    expect(result).toMatchObject({ status: 'retry_scheduled', intents: 1, motiu: 'L\'API està saturada (503)' });
    expect(calls.urls).toHaveLength(4); // la petició i 3 reintents; la cinquena no es fa
    expect(waits).toEqual([2000, 4000, 8000]);
    expect(calls.bulk).toHaveLength(0);
  });

  it('els 3 reintents són per a tota l\'execució, no per pàgina', async () => {
    // Pàgina 1: dos errors i respon. Pàgina 2: només queda un reintent.
    const { result, waits, calls } = await run([rawPage(1000), rawPage(2)], { statuses: [503, 503, 200, 503, 503, 200] });

    expect(result).toMatchObject({ status: 'retry_scheduled' });
    expect(calls.urls).toHaveLength(5);
    expect(waits).toEqual([2000, 4000, 8000]);
    expect(calls.bulk).toHaveLength(0); // la pàgina 1 tampoc s'ha desat
  });

  it.each([400, 404, 500])('un error no temporal (%i) no es reintenta', async (status) => {
    const { error, waits, calls } = await run([rawPage(3)], { statuses: [status, 200] });

    expect(error.message).toMatch(new RegExp(`Error de l'API \\(${status}\\)`));
    expect(calls.urls).toHaveLength(1);
    expect(waits).toEqual([]);
    expect(calls.state).toMatchObject({ status: 'failed' });
  });

  it('un JSON trencat no es reintenta', async () => {
    const fake = fakeContext([]);
    fake.context.http.get = async () => ({ statusCode: 200, headers: {}, body: { text: () => '[{"codi"' } });
    jest.setSystemTime(new Date('2026-12-02T04:00:00Z'));
    await expect(loadTrigger(fake.context).run()).rejects.toThrow('Error llegint el JSON de l\'API.');
  });

  it('respecta un Retry-After curt, però mai espera menys que l\'espera prevista', async () => {
    const short = await run([rawPage(3)], { statuses: [429, 200], headers: [{ 'Retry-After': ['5'] }] });
    expect(short.result).toMatchObject({ status: 'success', reintents: 1 });
    expect(short.waits).toEqual([5000]);

    const tiny = await run([rawPage(3)], { statuses: [429, 200], headers: [{ 'Retry-After': ['1'] }] });
    expect(tiny.waits).toEqual([2000]);
  });

  it('un Retry-After de més de 15 s no s\'espera dins l\'execució: es reprograma directament', async () => {
    const { result, waits, calls } = await run([rawPage(3)], { statuses: [429, 200], headers: [{ 'Retry-After': ['600'] }] });

    expect(result).toMatchObject({ status: 'retry_scheduled', proper_intent: '2026-12-02T04:30:00.000Z' });
    expect(calls.urls).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it('deixa una línia al log per cada error, amb el motiu i el reintent', async () => {
    await run([rawPage(3)], { statuses: [503, 'throw', 503, 503] });

    expect(retryLogs()).toEqual([
      'Error de la ingesta [saturacio] {"pagina":1,"estat_http":503}: L\'API està saturada (503). Reintent 1/3 d\'aquesta execució en 2 s.',
      'Error de la ingesta [connexio] {"pagina":1}: No s\'ha pogut connectar amb l\'API: timeout. Reintent 2/3 d\'aquesta execució en 4 s.',
      'Error de la ingesta [saturacio] {"pagina":1,"estat_http":503}: L\'API està saturada (503). Reintent 3/3 d\'aquesta execució en 8 s.',
      'Error de la ingesta [saturacio] {"pagina":1,"estat_http":503}: L\'API està saturada (503). Ingesta cancel·lada: ja s\'han fet els 3 reintents.',
    ]);
  });

  it('sense reintents, el resultat no canvia de forma', async () => {
    const { result } = await run([rawPage(3)]);
    expect(result).not.toHaveProperty('reintents');
  });

  it('espera de debò abans de reintentar', async () => {
    jest.setSystemTime(new Date('2026-12-02T04:00:00Z'));
    const fake = fakeContext([rawPage(3)], { statuses: [503, 200] });
    const running = loadTrigger(fake.context).run();

    await jest.advanceTimersByTimeAsync(1999);
    expect(fake.calls.urls).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(fake.calls.urls).toHaveLength(2);
    await expect(running).resolves.toMatchObject({ status: 'success', reintents: 1 });
  });

  it('si l\'entorn no té setTimeout, reintenta sense esperar', async () => {
    jest.setSystemTime(new Date('2026-12-02T04:00:00Z'));
    const fake = fakeContext([rawPage(3)], { statuses: [503, 200] });
    const { setTimeout: saved } = globalThis;
    globalThis.setTimeout = undefined;
    try {
      await expect(loadTrigger(fake.context).run()).resolves.toMatchObject({ status: 'success', reintents: 1 });
    } finally {
      globalThis.setTimeout = saved;
    }
  });
});

describe('trigger d\'Atlas: registre d\'errors i resum de cada execució (#280)', () => {
  const rawPage = (n) => Array.from({ length: n }, (_, i) => item(i));
  const NOW = new Date('2026-12-02T04:00:00Z');
  let logs;
  let errors;
  const summaries = () => logs.mock.calls.map(([line]) => line).filter((line) => line.startsWith('Resum de la ingesta: '))
    .map((line) => JSON.parse(line.slice('Resum de la ingesta: '.length)));
  const errorLines = () => errors.mock.calls.map(([line]) => line);
  const settle = async (promise) => {
    const outcome = promise.then((result) => ({ result }), (error) => ({ error }));
    await jest.runAllTimersAsync();
    return outcome;
  };
  const run = (pages, options, args) => {
    const fake = fakeContext(pages, options);
    return settle(loadTrigger(fake.context).run(args)).then((outcome) => ({ ...outcome, calls: fake.calls }));
  };
  // Context amb una col·lecció d'esdeveniments que falla en escriure.
  const failingWrites = (error) => {
    const fake = fakeContext([rawPage(3)]);
    const { get } = fake.context.services;
    fake.context.services.get = (name) => {
      const service = get(name);
      return service && {
        db: (d) => {
          const db = service.db(d);
          return { collection: (c) => (c === 'esdeveniments' ? { bulkWrite: async () => { throw error; } } : db.collection(c)) };
        },
      };
    };
    return fake;
  };

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'], now: NOW });
    logs = jest.spyOn(console, 'log').mockImplementation(() => {});
    errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('una execució correcta acaba amb un resum, que també es desa a l\'estat', async () => {
    const { result, calls } = await run([[item(1), item(2), item(3, { codi: 'amb espai' })]]);

    expect(result).toMatchObject({ status: 'success' });
    expect(errorLines()).toEqual([]);
    const [summary] = summaries();
    expect(summaries()).toHaveLength(1);
    expect(summary).toEqual({
      dia: '2026-12-02', intent: 1, forcada: false, resultat: 'success',
      inici: '2026-12-02T04:00:00.000Z', fi: '2026-12-02T04:00:00.000Z', durada_ms: 0,
      peticions: 1, reintents: 0, llegits: 3, processats: 2, inserits: 2, actualitzats: 0,
      descartats: { codi_invalid: 1 }, errors: 0, detall_errors: [],
    });
    // A l'estat: l'última execució i l'historial de les 30 últimes.
    const [write] = calls.stateWrites;
    expect(write.update.$set).toMatchObject({ status: 'success', ultimaExecucio: { resultat: 'success', processats: 2 } });
    expect(write.update.$push).toEqual({ historial: { $each: [write.update.$set.ultimaExecucio], $slice: -30 } });
    expect(JSON.parse(JSON.stringify(write.update.$set.ultimaExecucio))).toEqual(summary);
  });

  it('cada error de connexió o saturació deixa una línia i el resum els compta', async () => {
    const { result, calls } = await run([rawPage(3)], { statuses: [503, 'throw', 200] });

    expect(result).toMatchObject({ status: 'success', reintents: 2 });
    expect(errorLines()).toHaveLength(2);
    expect(summaries()[0]).toMatchObject({ resultat: 'success', peticions: 3, reintents: 2, errors: 2 });
    expect(calls.state.ultimaExecucio.detall_errors).toEqual([
      expect.objectContaining({ tipus: 'saturacio', pagina: 1, estat_http: 503, missatge: 'L\'API està saturada (503)',
        accio: 'Reintent 1/3 d\'aquesta execució en 2 s.', at: expect.any(Date) }),
      expect.objectContaining({ tipus: 'connexio', pagina: 1, missatge: 'No s\'ha pogut connectar amb l\'API: timeout' }),
    ]);
  });

  it('una ingesta cancel·lada i reprogramada també deixa el resum, amb el proper intent', async () => {
    const { result, calls } = await run([rawPage(3)], { statuses: [503, 503, 503, 503] });

    expect(result).toMatchObject({ status: 'retry_scheduled' });
    expect(errorLines()).toHaveLength(4);
    expect(summaries()[0]).toMatchObject({
      resultat: 'retry_scheduled', peticions: 4, reintents: 3, errors: 4,
      proper_intent: '2026-12-02T04:30:00.000Z', motiu: 'L\'API està saturada (503)',
    });
    expect(calls.state).toMatchObject({ status: 'retry_scheduled', ultimaExecucio: { resultat: 'retry_scheduled' } });
  });

  it.each([
    ['un error de l\'API', { statuses: [500] }, /^Error de la ingesta \[api\] \{"estat_http":500,"pagina":1\}: Error de l'API \(500\).*No es reintenta\.$/],
  ])('%s deixa una línia, el resum i l\'estat failed', async (_, options, line) => {
    const { error, calls } = await run([rawPage(3)], options);

    expect(error.message).toMatch(/500/);
    expect(errorLines()).toEqual([expect.stringMatching(line)]);
    expect(summaries()[0]).toMatchObject({ resultat: 'failed', errors: 1 });
    expect(calls.state).toMatchObject({ status: 'failed', ultimaExecucio: { resultat: 'failed', errors: 1 } });
  });

  it('un JSON trencat deixa una línia de tipus json', async () => {
    const fake = fakeContext([]);
    fake.context.http.get = async () => ({ statusCode: 200, headers: {}, body: { text: () => '[{"codi"' } });
    const { error } = await settle(loadTrigger(fake.context).run());

    expect(error.message).toBe('Error llegint el JSON de l\'API.');
    expect(errorLines()).toEqual([expect.stringMatching(/^Error de la ingesta \[json\] \{"pagina":1\}: Error llegint el JSON de l'API\. .*No es reintenta\.$/)]);
    expect(fake.calls.state.ultimaExecucio).toMatchObject({ resultat: 'failed', errors: 1, detall_errors: [{ tipus: 'json' }] });
  });

  it('un element que no es pot processar deixa una línia amb el seu codi i la ingesta continua', async () => {
    const { result, calls } = await run([[item(1), null, item(2)]]);

    expect(result).toMatchObject({ status: 'success', esdeveniments_processats: 2 });
    expect(errorLines()).toEqual([expect.stringMatching(/^Error de la ingesta \[element\] \{"codi":null\}: Element no processable: .*Es descarta\.$/)]);
    expect(calls.state.ultimaExecucio).toMatchObject({ resultat: 'success', errors: 1, descartats: { error_inesperat: 1 } });
  });

  it('un error en escriure a la BD deixa una línia amb el lot i l\'estat failed', async () => {
    const writeError = Object.assign(new Error('E11000 duplicate key'), { writeErrors: [{}, {}] });
    const fake = failingWrites(writeError);
    const { error } = await settle(loadTrigger(fake.context).run());

    expect(error).toBe(writeError);
    expect(errorLines()).toEqual([
      'Error de la ingesta [escriptura] {"lot":1,"operacions":3,"fallides":2}: E11000 duplicate key. La ingesta s\'atura.',
    ]);
    expect(fake.calls.state).toMatchObject({ status: 'failed', ultimaExecucio: { resultat: 'failed', processats: 3, errors: 1 } });
  });

  it('als logs hi surten tots els errors; al resum desat, els 20 primers i el total', async () => {
    const { calls } = await run([[item(1), ...Array(25).fill(null)]]);

    expect(errorLines()).toHaveLength(25);
    expect(calls.state.ultimaExecucio.errors).toBe(25);
    expect(calls.state.ultimaExecucio.detall_errors).toHaveLength(20);
  });

  it('un missatge d\'error molt llarg es retalla a 300 caràcters', async () => {
    const fake = fakeContext([]);
    fake.context.http.get = async () => ({ statusCode: 404, headers: {}, body: { text: () => 'x'.repeat(5000) } });
    await settle(loadTrigger(fake.context).run());
    expect(fake.calls.state.ultimaExecucio.detall_errors[0].missatge).toHaveLength(300);
  });

  it('un tick que no ha de fer res deixa el resum als logs però no escriu a l\'estat', async () => {
    const state = { _id: 'daily_agenda_sync', day: '2026-12-02', status: 'success', attempts: 1 };
    const { result, calls } = await run([rawPage(3)], { state });

    expect(result).toEqual({ status: 'already_done' });
    expect(summaries()).toEqual([expect.objectContaining({ resultat: 'already_done', intent: null, peticions: 0, errors: 0 })]);
    expect(calls.stateWrites).toHaveLength(0);
  });

  it('una execució manual queda marcada com a forçada', async () => {
    await run([rawPage(3)], {}, { force: true });
    expect(summaries()[0]).toMatchObject({ forcada: true, resultat: 'success' });
  });

  it('un error inesperat també queda registrat', async () => {
    const fake = fakeContext([rawPage(3)]);
    fake.context.http.get = async () => null; // resposta buida: TypeError dins la sincronització
    const { error } = await settle(loadTrigger(fake.context).run());

    expect(error).toBeInstanceOf(TypeError);
    expect(errorLines()).toEqual([expect.stringMatching(/^Error de la ingesta \[inesperat\]: .*La ingesta s'atura\.$/)]);
    expect(fake.calls.state).toMatchObject({ status: 'failed', ultimaExecucio: { errors: 1 } });
  });

  it('si no es pot desar l\'estat, ho diu al log i llança l\'error', async () => {
    const fake = fakeContext([rawPage(3)]);
    const { get } = fake.context.services;
    fake.context.services.get = (name) => {
      const service = get(name);
      return service && { db: (d) => {
        const db = service.db(d);
        return { collection: (c) => (c === 'estatSincronitzacio'
          ? { findOne: async () => null, updateOne: async () => { throw new Error('connexió amb Atlas perduda'); } }
          : db.collection(c)) };
      } };
    };
    const { error } = await settle(loadTrigger(fake.context).run());

    expect(error.message).toBe('connexió amb Atlas perduda');
    expect(errorLines()).toEqual([
      'Error de la ingesta [estat]: no s\'ha pogut desar l\'estat de l\'execució: connexió amb Atlas perduda',
    ]);
    expect(summaries()).toHaveLength(1); // el resum ja s'ha escrit al log abans
  });

  it('si no es pot llegir l\'estat, ho diu al log, deixa un resum failed i no crida l\'API', async () => {
    const fake = fakeContext([rawPage(3)]);
    const { get } = fake.context.services;
    let writes = 0;
    fake.context.services.get = (name) => {
      const service = get(name);
      return service && { db: (d) => {
        const db = service.db(d);
        return { collection: (c) => (c === 'estatSincronitzacio'
          ? {
            findOne: async () => { throw new Error('connexió amb Atlas perduda'); },
            updateOne: async () => { writes += 1; },
          }
          : db.collection(c)) };
      } };
    };
    const { error } = await settle(loadTrigger(fake.context).run());

    expect(error.message).toBe('connexió amb Atlas perduda');
    expect(errorLines()).toEqual([
      'Error de la ingesta [estat]: no s\'ha pogut llegir l\'estat de la sincronització: connexió amb Atlas perduda. '
        + 'La ingesta s\'atura sense cridar l\'API.',
    ]);
    expect(summaries()).toEqual([expect.objectContaining({
      dia: '2026-12-02', intent: null, resultat: 'failed', motiu: 'connexió amb Atlas perduda',
      peticions: 0, reintents: 0, llegits: 0, errors: 1,
      detall_errors: [expect.objectContaining({ tipus: 'estat', accio: 'La ingesta s\'atura sense cridar l\'API.' })],
    })]);
    expect(fake.calls.urls).toEqual([]);
    expect(writes).toBe(0);
  });

  it('una execució forçada tampoc continua si no es pot llegir l\'estat', async () => {
    const fake = fakeContext([rawPage(3)]);
    const { get } = fake.context.services;
    fake.context.services.get = (name) => {
      const service = get(name);
      return service && { db: (d) => {
        const db = service.db(d);
        return { collection: (c) => (c === 'estatSincronitzacio'
          ? { findOne: async () => { throw new Error('timeout'); } }
          : db.collection(c)) };
      } };
    };
    const { error } = await settle(loadTrigger(fake.context).run({ force: true }));

    expect(error.message).toBe('timeout');
    expect(summaries()).toEqual([expect.objectContaining({ forcada: true, resultat: 'failed', peticions: 0 })]);
    expect(fake.calls.urls).toEqual([]);
  });

  it('sense el servei de BD, ho diu al log', async () => {
    const { error } = await settle(loadTrigger({ services: { get: () => null } }).run());
    expect(error.message).toMatch(/No s'ha trobat el servei de base de dades/);
    expect(errorLines()).toEqual([expect.stringMatching(/^Error de la ingesta \[configuracio\]: No s'ha trobat/)]);
  });
});
