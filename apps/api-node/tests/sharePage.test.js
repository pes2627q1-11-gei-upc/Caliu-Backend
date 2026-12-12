import { jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../src/app.js';
import Event from '../src/models/Event.js';
import ShareLink from '../src/models/ShareLink.js';
import { textHash } from '../src/domain/eventTranslation.js';
import { SHARE_PAGE_CSP, escapeHtml, formatEventDate, renderSharePage } from '../src/domain/sharePage.js';
import { safeUrl } from '../src/domain/shareLink.js';

// #344: GET /s/{code}, pàgina web pública d'un enllaç compartit. Models simulats, cap MongoDB.
const CODE = 'Ab3_-xYz09';
const CREATOR = '64b7f0c2a1b2c3d4e5f60901';
const UPCOMING = '6710f1c2a1b2c3d4e5f60b01';
const ENDED = '6710f1c2a1b2c3d4e5f60b02';
const DELETED = '6710f1c2a1b2c3d4e5f60b04';
const DAY = 24 * 3600_000;

const EVENTS = {
  [UPCOMING]: {
    _id: new mongoose.Types.ObjectId(UPCOMING),
    title: 'Concert <script>alert(1)</script> & amics',
    sourceLanguage: 'ca',
    translations: { en: { title: { text: 'Concert and friends', sourceHash: textHash('Concert <script>alert(1)</script> & amics') } } },
    startDate: new Date(Date.now() + DAY),
    endDate: new Date(Date.now() + 2 * DAY),
    municipality: 'Girona',
    address: 'Plaça del Vi, 1',
    url: 'https://agenda.example/concert?a=1&b=2',
    images: ['https://img.example/foto 1.jpg'],
    email: 'organitzacio@example.cat',
    phone: '+34 600 000 000',
  },
  [ENDED]: {
    _id: new mongoose.Types.ObjectId(ENDED), title: 'Fira', startDate: new Date(Date.now() - 3 * DAY), endDate: new Date(Date.now() - DAY),
    municipality: 'Vic', url: 'javascript:alert(1)', images: ['http://img.example/insegura.jpg'],
  },
};

beforeEach(() => {
  jest.spyOn(ShareLink, 'findOne').mockImplementation(({ code }) => ({
    select: () => ({
      lean: async () => (code === CODE ? {
        code, createdAt: new Date(), createdBy: CREATOR, eventIds: [ENDED, DELETED, UPCOMING].map((id) => new mongoose.Types.ObjectId(id)),
      } : null),
    }),
  }));
  jest.spyOn(Event, 'find').mockImplementation(({ _id: { $in: ids } }) => ({
    select: () => ({ lean: async () => ids.map(String).filter((id) => EVENTS[id]).map((id) => ({ ...EVENTS[id] })) }),
  }));
});
afterEach(() => jest.restoreAllMocks());

describe('#344 domini de la pàgina', () => {
  it('escapa els caràcters especials d’HTML', () => {
    expect(escapeHtml(`<a href="x" title='y'>&`)).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;');
    expect(escapeHtml(undefined)).toBe('');
  });

  it('només accepta URL dels protocols admesos i les normalitza', () => {
    expect(safeUrl('http://example.cat/a b')).toBe('http://example.cat/a%20b');
    expect(safeUrl('http://example.cat', ['https:'])).toBeNull();
    for (const value of ['javascript:alert(1)', 'data:text/html,x', '/relativa', '', undefined]) expect(safeUrl(value)).toBeNull();
  });

  it('formata les dates en hora de Barcelona i en cada idioma', () => {
    const allDay = { startDate: new Date('2026-12-25T23:00:00Z'), endDate: new Date('2026-12-26T22:59:59Z') };
    expect(formatEventDate(allDay)).toMatch(/^dissabte, 26 de desembre del? 2026$/);
    expect(formatEventDate(allDay, 'es')).toBe('sábado, 26 de diciembre de 2026');
    expect(formatEventDate(allDay, 'en')).toMatch(/^Saturday,? 26 December 2026$/);

    const withTime = { startDate: new Date('2026-12-26T18:30:00Z'), endDate: new Date('2026-12-26T20:00:00Z') };
    expect(formatEventDate(withTime, 'es')).toBe('sábado, 26 de diciembre de 2026, 19:30');

    const several = { startDate: new Date('2026-12-25T23:00:00Z'), endDate: new Date('2027-01-06T22:59:59Z') };
    expect(formatEventDate(several, 'es')).toBe('26 de diciembre de 2026 – 6 de enero de 2027');
  });

  it('el títol només compta els esdeveniments que encara existeixen', () => {
    const upcoming = { id: UPCOMING, title: 'Concert', startDate: new Date(), endDate: new Date(), municipality: 'Girona', status: 'upcoming' };
    const html = renderSharePage({ events: [upcoming, { id: DELETED, status: 'missing' }] });
    expect(html).toContain('<title>Un esdeveniment per a tu · Caliu</title>');
    expect(html).toContain('<meta property="og:title" content="Un esdeveniment per a tu">');
  });

  it('si tots s’han esborrat, el títol ho diu', () => {
    const html = renderSharePage({ events: [{ id: DELETED, status: 'missing' }] });
    expect(html).toContain('<title>Aquest pla ja no està disponible · Caliu</title>');
    expect(renderSharePage({ events: [{ id: DELETED, status: 'missing' }] }, 'en')).toContain('<h1>This plan is no longer available</h1>');
    expect(html).toContain('ja no està disponible');
    expect(html).not.toContain('og:image');
  });
});

describe('#344 GET /s/{code}', () => {
  it('mostra títol, data, ubicació i enllaç oficial de cada esdeveniment, en l’ordre de l’enllaç', async () => {
    const res = await request(app).get(`/s/${CODE}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.text).toContain('<html lang="ca">');
    expect(res.text).toContain('<h1>2 esdeveniments per a tu</h1>'); // l'esborrat no compta
    expect(res.text).toContain('<p>Plaça del Vi, 1, Girona</p>');
    expect(res.text).toContain('href="https://agenda.example/concert?a=1&amp;b=2"');
    expect(res.text).toContain('src="https://img.example/foto%201.jpg"');
    expect(res.text.indexOf('<h2>Fira</h2>')).toBeLessThan(res.text.indexOf('<h2>Concert &lt;script&gt;'));
  });

  it('indica els esdeveniments passats i els que ja no existeixen', async () => {
    const { text } = await request(app).get(`/s/${CODE}`);
    expect(text.match(/Ja ha passat/g)).toHaveLength(1);
    expect(text.match(/Aquest esdeveniment ja no està disponible/g)).toHaveLength(1);
  });

  it('no executa codi dels esdeveniments: text escapat, URL segures i CSP sense scripts', async () => {
    const res = await request(app).get(`/s/${CODE}`);
    expect(res.text).not.toContain('<script');
    expect(res.text).not.toContain('javascript:');
    expect(res.text).not.toContain('insegura.jpg');
    const csp = res.headers['content-security-policy'];
    expect(csp).toBe(SHARE_PAGE_CSP);
    expect(csp).toContain("default-src 'none'");
    const style = /<style>([\s\S]*?)<\/style>/.exec(res.text)[1];
    expect(csp).toContain(`'sha256-${createHash('sha256').update(style).digest('base64')}'`);
  });

  it('no exposa qui ha creat l’enllaç ni dades de contacte (RNF-12)', async () => {
    const { text } = await request(app).get(`/s/${CODE}`);
    for (const leak of [CREATOR, 'createdBy', 'organitzacio@example.cat', '+34']) expect(text).not.toContain(leak);
  });

  it('usa l’idioma de lang o del navegador, i català si no n’hi ha cap d’admès', async () => {
    const english = await request(app).get(`/s/${CODE}`).set('Accept-Language', 'en-GB');
    expect(english.text).toContain('<html lang="en">');
    expect(english.text).toContain('Concert and friends');
    expect(english.headers.vary).toMatch(/Accept-Language/);
    expect((await request(app).get(`/s/${CODE}?lang=es`)).text).toContain('2 eventos para ti');
    expect((await request(app).get(`/s/${CODE}`).set('Accept-Language', 'fr')).text).toContain('<html lang="ca">');
    const invalid = await request(app).get(`/s/${CODE}?lang=fr`);
    expect(invalid.status).toBe(200);
    expect(invalid.text).toContain('<html lang="ca">');
  });

  it('respon 404 amb una pàgina, no un JSON, si l’enllaç no existeix', async () => {
    for (const code of ['ZZZZZZZZZZ', 'codi-curt']) {
      const res = await request(app).get(`/s/${code}`);
      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toMatch(/text\/html/);
      expect(res.text).toContain('Enllaç no trobat');
      expect(res.text).not.toContain(code);
    }
  });

  it('respon 500 amb una pàgina si falla la base de dades, sense detalls als logs', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    Event.find.mockImplementation(() => { throw new Error('mongodb://secret'); });
    const res = await request(app).get(`/s/${CODE}?lang=en`);
    expect(res.status).toBe(500);
    expect(res.text).toContain('Could not load');
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
  });
});
