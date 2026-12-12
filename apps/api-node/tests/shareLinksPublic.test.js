import { jest } from '@jest/globals';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../src/app.js';
import Event from '../src/models/Event.js';
import ShareLink from '../src/models/ShareLink.js';
import { textHash } from '../src/domain/eventTranslation.js';
import { isShareCode, publicShareEvent, shareEventStatus } from '../src/domain/shareLink.js';
import { findPublicShareLink } from '../src/services/shareLinks.js';

// #342: GET /share-links/{code}, consulta pública sense dades personals. Models simulats, cap MongoDB.
const CODE = 'Ab3_-xYz09';
const CREATOR = '64b7f0c2a1b2c3d4e5f60901';
const UPCOMING = '6710f1c2a1b2c3d4e5f60b01';
const ENDED = '6710f1c2a1b2c3d4e5f60b02';
const ARCHIVED = '6710f1c2a1b2c3d4e5f60b03';
const DELETED = '6710f1c2a1b2c3d4e5f60b04';
const DAY = 24 * 3600_000;
const now = Date.now();

const EVENTS = {
  [UPCOMING]: {
    _id: new mongoose.Types.ObjectId(UPCOMING),
    title: 'Concert de Sant Esteve',
    sourceLanguage: 'ca',
    translations: { en: { title: { text: 'Saint Stephen concert', sourceHash: textHash('Concert de Sant Esteve') } } },
    startDate: new Date(now + DAY),
    endDate: new Date(now + DAY + 7200_000),
    municipality: 'Girona',
    address: 'Plaça del Vi, 1',
    url: 'https://agenda.example/concert',
    images: ['https://img.example/1.jpg', 'https://img.example/2.jpg'],
    email: 'organitzacio@example.cat',
    phone: '+34 600 000 000',
  },
  [ENDED]: { _id: new mongoose.Types.ObjectId(ENDED), title: 'Fira', startDate: new Date(now - 3 * DAY), endDate: new Date(now - DAY), municipality: 'Vic', address: '', url: '', images: [] },
  [ARCHIVED]: { _id: new mongoose.Types.ObjectId(ARCHIVED), title: 'Exposició', startDate: new Date(now - DAY), endDate: new Date(now - 3600_000), municipality: '', archivedAt: new Date(now) },
};

let links;

beforeEach(() => {
  links = {
    [CODE]: {
      _id: new mongoose.Types.ObjectId(), code: CODE, createdAt: new Date('2026-12-01T09:00:00Z'), createdBy: CREATOR,
      eventIds: [ENDED, DELETED, UPCOMING, ARCHIVED].map((id) => new mongoose.Types.ObjectId(id)),
    },
  };
  // Com MongoDB: la projecció de select() decideix quins camps surten.
  jest.spyOn(ShareLink, 'findOne').mockImplementation(({ code }) => ({
    select: (fields) => ({
      lean: async () => {
        const link = links[code];
        return link ? Object.fromEntries(['_id', ...fields.split(' ')].map((field) => [field, link[field]])) : null;
      },
    }),
  }));
  jest.spyOn(Event, 'find').mockImplementation(({ _id: { $in: ids } }) => ({
    select: () => ({ lean: async () => ids.map(String).filter((id) => EVENTS[id]).map((id) => ({ ...EVENTS[id] })) }),
  }));
});
afterEach(() => jest.restoreAllMocks());

describe('#342 domini de la consulta pública', () => {
  it('reconeix només codis amb el format dels enllaços', () => {
    expect(isShareCode(CODE)).toBe(true);
    expect(isShareCode('curt')).toBe(false);
    expect(isShareCode('Ab3_-xYz09X')).toBe(false);
    expect(isShareCode('Ab3_-xYz0.')).toBe(false);
    expect(isShareCode(undefined)).toBe(false);
  });

  it('decideix l’estat: missing, past o upcoming', () => {
    const at = new Date('2026-12-07T12:00:00Z');
    expect(shareEventStatus(null, at)).toBe('missing');
    expect(shareEventStatus({ startDate: new Date('2026-12-08'), endDate: new Date('2026-12-09') }, at)).toBe('upcoming');
    expect(shareEventStatus({ startDate: new Date('2026-12-06'), endDate: new Date('2026-12-08') }, at)).toBe('upcoming');
    expect(shareEventStatus({ startDate: new Date('2026-12-01'), endDate: new Date('2026-12-02') }, at)).toBe('past');
    expect(shareEventStatus({ startDate: new Date('2026-12-06') }, at)).toBe('past');
    expect(shareEventStatus({ startDate: new Date(Date.now() + DAY) })).toBe('upcoming');
  });

  it('un esdeveniment arxivat que l’agenda ha allargat torna a ser upcoming sense esperar l’arxivat diari', () => {
    const at = new Date('2026-12-07T12:00:00Z');
    const extended = { startDate: new Date('2026-11-01'), endDate: new Date('2026-12-31'), archivedAt: new Date('2026-12-01') };
    expect(shareEventStatus(extended, at)).toBe('upcoming');
    expect(shareEventStatus({ ...extended, endDate: new Date('2026-11-30') }, at)).toBe('past');
  });

  it('només mostra els camps públics i omet els opcionals buits', () => {
    const event = EVENTS[ENDED];
    expect(publicShareEvent(ENDED, { ...event, endDate: undefined, municipality: undefined })).toEqual({
      id: ENDED, title: 'Fira', startDate: event.startDate, endDate: event.startDate, municipality: '', status: 'past',
    });
    expect(publicShareEvent(DELETED, undefined)).toEqual({ id: DELETED, status: 'missing' });
  });

  it('només retorna URL segures: enllaç oficial http(s) i imatge https', () => {
    const event = EVENTS[ENDED];
    const urls = (url, images) => {
      const { officialUrl, imageUrl } = publicShareEvent(ENDED, { ...event, url, images });
      return { officialUrl, imageUrl };
    };
    expect(urls('http://agenda.example/a b', ['https://img.example/1 a.jpg', 'https://img.example/2.jpg']))
      .toEqual({ officialUrl: 'http://agenda.example/a%20b', imageUrl: 'https://img.example/1%20a.jpg' });
    expect(urls('javascript:alert(1)', ['http://img.example/1.jpg'])).toEqual({ officialUrl: undefined, imageUrl: undefined });
    expect(urls('data:text/html,x', ['javascript:alert(1)'])).toEqual({ officialUrl: undefined, imageUrl: undefined });
    expect(urls('/relativa', [])).toEqual({ officialUrl: undefined, imageUrl: undefined });
  });
});

describe('#342 GET /share-links/{code}', () => {
  it('respon 200 amb els esdeveniments en l’ordre de l’enllaç i el seu estat', async () => {
    const res = await request(app).get(`/share-links/${CODE}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      code: CODE,
      createdAt: '2026-12-01T09:00:00.000Z',
      events: [
        { id: ENDED, title: 'Fira', startDate: EVENTS[ENDED].startDate.toISOString(), endDate: EVENTS[ENDED].endDate.toISOString(), municipality: 'Vic', status: 'past' },
        { id: DELETED, status: 'missing' },
        {
          id: UPCOMING,
          title: 'Concert de Sant Esteve',
          startDate: EVENTS[UPCOMING].startDate.toISOString(),
          endDate: EVENTS[UPCOMING].endDate.toISOString(),
          municipality: 'Girona',
          address: 'Plaça del Vi, 1',
          officialUrl: 'https://agenda.example/concert',
          imageUrl: 'https://img.example/1.jpg',
          status: 'upcoming',
        },
        expect.objectContaining({ id: ARCHIVED, title: 'Exposició', status: 'past' }),
      ],
    });
  });

  it('no exposa qui ha creat l’enllaç ni dades de contacte (RNF-12)', async () => {
    const res = await request(app).get(`/share-links/${CODE}`);
    const body = JSON.stringify(res.body);
    for (const leak of [CREATOR, 'createdBy', '@example.cat', '+34', '"_id"', '__v']) expect(body).not.toContain(leak);
    expect(Object.keys(res.body).sort()).toEqual(['code', 'createdAt', 'events']);
  });

  it('no demana el creador a MongoDB', async () => {
    let projection;
    ShareLink.findOne.mockImplementation(() => ({ select: (fields) => { projection = fields; return { lean: async () => null }; } }));
    await request(app).get(`/share-links/${CODE}`);
    expect(projection).not.toContain('createdBy');
  });

  it('és pública: no cal sessió i ignora la capçalera Authorization', async () => {
    const res = await request(app).get(`/share-links/${CODE}`).set('Authorization', 'Bearer no-valid');
    expect(res.status).toBe(200);
  });

  it('tradueix el títol amb lang o Accept-Language si hi ha traducció vigent', async () => {
    const titleOf = (res) => res.body.events.find(({ id }) => id === UPCOMING).title;
    expect(titleOf(await request(app).get(`/share-links/${CODE}?lang=en`))).toBe('Saint Stephen concert');
    const res = await request(app).get(`/share-links/${CODE}`).set('Accept-Language', 'en-GB,ca;q=0.5');
    expect(titleOf(res)).toBe('Saint Stephen concert');
    expect(res.headers.vary).toMatch(/Accept-Language/);
    expect(titleOf(await request(app).get(`/share-links/${CODE}?lang=es`))).toBe('Concert de Sant Esteve');
  });

  it('respon 400 amb un lang no vàlid', async () => {
    const res = await request(app).get(`/share-links/${CODE}?lang=fr`);
    expect(res.status).toBe(400);
  });

  it('respon 404 SHARE_LINK_NOT_FOUND si el codi no existeix', async () => {
    const res = await request(app).get('/share-links/ZZZZZZZZZZ');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Enllaç no trobat', code: 'SHARE_LINK_NOT_FOUND' });
  });

  it('respon 404 sense consultar MongoDB si el codi no té el format', async () => {
    const res = await request(app).get('/share-links/massa-llarg-per-ser-un-codi');
    expect(res.status).toBe(404);
    expect(ShareLink.findOne).not.toHaveBeenCalled();
  });

  it('passa els errors de la base de dades al gestor d’errors (500)', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    Event.find.mockImplementation(() => { throw new Error('down'); });
    const res = await request(app).get(`/share-links/${CODE}`);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Error intern del servidor' });
  });
});

describe('#342 servei findPublicShareLink', () => {
  it('usa l’hora indicada per decidir l’estat', async () => {
    const link = await findPublicShareLink(CODE, { now: new Date(now + 10 * DAY) });
    expect(link.events.map(({ status }) => status)).toEqual(['past', 'missing', 'past', 'past']);
    expect((await findPublicShareLink(CODE)).events[2].status).toBe('upcoming');
  });
});
