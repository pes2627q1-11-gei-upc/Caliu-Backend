import { jest } from '@jest/globals';
import { originalHash, textHash, needsTranslation, localizeEvent } from '../src/domain/eventTranslation.js';
import { eventLanguage } from '../src/domain/eventLanguage.js';
import { translatePendingEvents, translationOptions } from '../src/services/eventTranslations.js';

const NOW = new Date('2026-12-02T04:30:00Z');
const EVENT = { _id: 'event-1', title: 'Concert', description: 'Música en directe', schedule: 'A les 19 h' };
const reply = (texts = EVENT, sourceLanguage = 'ca') => ({
  sourceLanguage,
  translations: Object.fromEntries(['ca', 'es', 'en'].filter((lang) => lang !== sourceLanguage).map((lang) => [lang,
    Object.fromEntries(['title', 'description', 'schedule'].map((field) => [field, texts[field] ? `${lang}: ${texts[field]}` : ''])),
  ])),
});

function context(events = [EVENT]) {
  const cursor = { async *[Symbol.asyncIterator]() { yield* events; }, close: jest.fn() };
  cursor.sort = jest.fn(() => cursor);
  cursor.batchSize = jest.fn(() => cursor);
  const collection = { find: jest.fn(() => cursor), updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }) };
  const translator = { translate: jest.fn(async (texts) => reply(texts)) };
  const wait = jest.fn();
  const run = (options = {}) => translatePendingEvents({ collection, translator, wait, now: () => NOW, ...options });
  return { cursor, collection, translator, wait, run };
}

function translated(event = EVENT) {
  return { ...event, sourceLanguage: 'ca', sourceHash: originalHash(event), translations: Object.fromEntries(['es', 'en'].map((lang) => [lang,
    Object.fromEntries(['title', 'description', 'schedule'].map((field) => [field, { text: `${lang}: ${event[field]}`, sourceHash: textHash(event[field]) }])),
  ])) };
}

describe('traducció persistent per camp', () => {
  test('SHA-256 conegut i absència equivalent a text buit', () => {
    expect(textHash('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(textHash()).toBe(textHash(''));
    expect(originalHash({ title: 'a' })).toBe(originalHash({ title: 'a', description: '', schedule: '' }));
  });
  test('original, buit i traduccions parcials o obsoletes', () => {
    const doc = translated();
    expect(needsTranslation(doc)).toBe(false);
    expect(localizeEvent(doc, 'en').title).toBe('en: Concert');
    expect(localizeEvent(doc, 'ca').title).toBe(EVENT.title);
    expect(localizeEvent(doc, null).title).toBe(EVENT.title);
    expect(localizeEvent(doc, 'fr').title).toBe(EVENT.title);
    const changed = { ...doc, title: 'Títol nou' };
    expect(localizeEvent(changed, 'es').title).toBe('Títol nou');
    expect(localizeEvent(changed, 'es').description).toBe('es: Música en directe');
    expect(needsTranslation(changed)).toBe(true);
    delete doc.translations.es.title;
    expect(needsTranslation(doc)).toBe(true);
    expect(localizeEvent(doc, 'es').title).toBe(EVENT.title);
    expect(EVENT).not.toHaveProperty('translations');
  });
});

describe('selecció única d’idioma', () => {
  const language = (lang, header) => eventLanguage({ query: lang === undefined ? {} : { lang }, get: () => header }, { vary: jest.fn() });
  test.each([
    ['es', 'en', 'es'], [undefined, 'en-GB;q=0.8,ca;q=0.9', 'ca'],
    [undefined, 'fr;q=1,es-ES;q=0.5', 'es'], [undefined, 'en;q=0,es;q=0.2', 'es'],
    [undefined, undefined, null], [undefined, 'fr,*', null],
    [undefined, 'en;q=bogus,es;q=2,ca;q=-1', null], [undefined, 'en;foo=bar', 'en'],
  ])('lang=%s Accept-Language=%s -> %s', (lang, header, expected) => expect(language(lang, header)).toBe(expected));
  test.each(['fr', '', ['es', 'en'], { lang: 'es' }])('rebutja lang invàlid %p', (lang) => expect(() => language(lang)).toThrow('lang'));
});

describe('job i backfill compartits', () => {
  test.each(['ca', 'es', 'en'])('detecta original %s i només desa els altres dos idiomes', async (sourceLanguage) => {
    const c = context();
    c.translator.translate.mockResolvedValue(reply(EVENT, sourceLanguage));
    expect(await c.run()).toMatchObject({ translated: 1 });
    const saved = c.collection.updateOne.mock.calls[1][1].$set;
    expect(saved.sourceLanguage).toBe(sourceLanguage);
    expect(Object.keys(saved.translations)).toEqual(['ca', 'es', 'en'].filter((language) => language !== sourceLanguage));
  });
  test('tradueix un esdeveniment nou als altres dos idiomes i desa hashes', async () => {
    const c = context();
    expect(await c.run()).toMatchObject({ translated: 1, requests: 1, failed: 0 });
    expect(c.translator.translate).toHaveBeenCalledWith({ title: EVENT.title, description: EVENT.description, schedule: EVENT.schedule });
    const saved = c.collection.updateOne.mock.calls[1][1].$set;
    expect(saved).toMatchObject({ sourceLanguage: 'ca', sourceHash: originalHash(EVENT) });
    expect(saved.translations.ca).toBeUndefined();
    expect(saved.translations.es.title).toEqual({ text: 'es: Concert', sourceHash: textHash('Concert') });
    expect(c.cursor.close).toHaveBeenCalled();
    expect(c.collection.find.mock.calls[0][0]).toEqual({ endDate: { $gte: NOW } });
  });
  test('no retradueix originals sense canvis; un canvi de text sí', async () => {
    const c = context([translated(), { ...translated(), schedule: 'A les 20 h' }]);
    expect(await c.run()).toMatchObject({ scanned: 2, translated: 1, requests: 1 });
    expect(c.translator.translate).toHaveBeenCalledTimes(1);
  });
  test('backfill de documents antics amb camps absents, per lots i amb límits', async () => {
    const c = context([{ _id: '1', title: 'Primer' }, { ...EVENT, _id: '2' }, { ...EVENT, _id: '3' }]);
    expect(await c.run({ all: true, batchSize: 2, maxRequests: 2 })).toMatchObject({ translated: 2, requests: 2 });
    expect(c.collection.find.mock.calls[0][0]).toEqual({});
    expect(c.cursor.batchSize).toHaveBeenCalledWith(2);
    expect(c.wait.mock.calls).toEqual([[0], [30000]]);
    expect(c.translator.translate.mock.calls[0][0]).toEqual({ title: 'Primer', description: '', schedule: '' });
  });
  test('dry-run compta tots els pendents sense escriure ni traduir', async () => {
    const c = context([EVENT, translated()]);
    expect(await c.run({ dryRun: true })).toMatchObject({ scanned: 2, pending: 1, requests: 0 });
    expect(c.translator.translate).not.toHaveBeenCalled();
    expect(c.collection.updateOne).not.toHaveBeenCalled();
  });
  test('un error no elimina l’esdeveniment ni impedeix traduir el següent', async () => {
    const c = context([EVENT, { ...EVENT, _id: '2' }]);
    c.translator.translate.mockRejectedValueOnce(new Error('secret del proveïdor'));
    expect(await c.run()).toMatchObject({ failed: 1, translated: 1, requests: 2 });
    const error = c.collection.updateOne.mock.calls[1][1].$set;
    expect(error['translationJob.errorCode']).toBe('UNAVAILABLE');
    expect(error['translationJob.nextAttemptAt']).toEqual(new Date(NOW.getTime() + 3600000));
    expect(JSON.stringify(c.collection.updateOne.mock.calls)).not.toContain('secret');
  });
  test('429 atura la passada i deixa pendent per a la pròxima execució', async () => {
    const c = context([EVENT, EVENT]);
    c.translator.translate.mockRejectedValue(Object.assign(new Error(), { code: 'RATE_LIMIT' }));
    expect(await c.run()).toMatchObject({ failed: 1, requests: 1 });
    expect(c.collection.updateOne.mock.calls[1][1].$set['translationJob.errorCode']).toBe('RATE_LIMIT');
    const retry = context([{ ...EVENT, translationJob: {
      sourceHash: originalHash(EVENT), nextAttemptAt: new Date(NOW.getTime() - 1),
    } }]);
    expect(await retry.run()).toMatchObject({ translated: 1 });
  });
  test('respecta reintents diferits, però un text nou es pot tornar a provar', async () => {
    const job = { sourceHash: originalHash(EVENT), nextAttemptAt: new Date(NOW.getTime() + 1000) };
    const c = context([{ ...EVENT, translationJob: job }, { ...EVENT, title: 'Nou', translationJob: job }]);
    expect(await c.run()).toMatchObject({ deferred: 1, translated: 1 });
  });
  test.each([
    [undefined, 1, 1], [1, 2, 24], [2, 3, 7 * 24], [6, 7, 7 * 24],
  ])('amb %p intents anteriors, desa l’intent %i i espera %i hores', async (previous, attempts, hours) => {
    const c = context([{ ...EVENT, translationJob: {
      sourceHash: originalHash(EVENT), attempts: previous, nextAttemptAt: new Date(NOW.getTime() - 1),
    } }]);
    c.translator.translate.mockRejectedValue(new Error('offline'));
    expect(await c.run()).toMatchObject({ failed: 1, requests: 1 });
    expect(c.collection.updateOne.mock.calls[0][1].$set).toMatchObject({
      'translationJob.attempts': attempts, 'translationJob.lastAttemptAt': NOW,
    });
    expect(c.collection.updateOne.mock.calls[1][1].$set['translationJob.nextAttemptAt'])
      .toEqual(new Date(NOW.getTime() + hours * 3600000));
  });
  test('un original modificat reinicia els intents i l’espera encara que el reintent anterior fos llunyà', async () => {
    const c = context([{ ...EVENT, title: 'Text corregit', translationJob: {
      sourceHash: originalHash(EVENT), attempts: 8, nextAttemptAt: new Date(NOW.getTime() + 7 * 24 * 3600000),
    } }]);
    c.translator.translate.mockRejectedValue(new Error('offline'));
    expect(await c.run()).toMatchObject({ failed: 1, requests: 1, deferred: 0 });
    expect(c.collection.updateOne.mock.calls[0][1].$set['translationJob.attempts']).toBe(1);
    expect(c.collection.updateOne.mock.calls[1][1].$set['translationJob.nextAttemptAt'])
      .toEqual(new Date(NOW.getTime() + 3600000));
  });
  test('no crida el proveïdor si un altre job ja ha reclamat l’esdeveniment', async () => {
    const c = context();
    c.collection.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    expect(await c.run()).toMatchObject({ locked: 1, requests: 0 });
  });
  test('descarta una resposta si l’original ha canviat durant la traducció', async () => {
    const c = context();
    c.collection.updateOne.mockResolvedValueOnce({ matchedCount: 1 }).mockResolvedValueOnce({ matchedCount: 0 });
    expect(await c.run()).toMatchObject({ stale: 1, translated: 0 });
    const [filter] = c.collection.updateOne.mock.calls[1];
    expect(filter).toMatchObject({ title: EVENT.title, description: EVENT.description, schedule: EVENT.schedule });
    expect(filter['translationJob.leaseToken']).toBeTruthy();
  });
  test('respostes incompletes també queden pendents', async () => {
    const c = context();
    c.translator.translate.mockResolvedValue({ sourceLanguage: 'ca', translations: {} });
    expect(await c.run()).toMatchObject({ failed: 1, translated: 0 });
    expect(c.collection.updateOne.mock.calls[1][1].$set['translationJob.errorCode']).toBe('INVALID_RESPONSE');
  });
  test('tanca el cursor i allibera el lease si falla MongoDB', async () => {
    const c = context();
    c.collection.updateOne.mockResolvedValueOnce({ matchedCount: 1 }).mockRejectedValueOnce(new Error('db failure'));
    await expect(c.run()).rejects.toThrow('db failure');
    expect(c.collection.updateOne).toHaveBeenCalledTimes(3);
    expect(c.cursor.close).toHaveBeenCalled();
  });
  test.each([{ batchSize: 0 }, { requestsPerMinute: NaN }, { requestsPerMinute: 61 }, { maxRequests: 1.5 }])('valida les opcions %p', (options) => {
    expect(() => translationOptions(options)).toThrow('enter');
  });
});
