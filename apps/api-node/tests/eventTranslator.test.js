import { jest } from '@jest/globals';
import { createEventTranslator, validateTranslation } from '../src/integrations/eventTranslator.js';
import { parseTranslationArgs, runTranslationCommand } from '../src/scripts/translateEvents.js';

const TEXTS = { title: 'Concert', description: '', schedule: 'A les 19 h' };
const RESULT = { sourceLanguage: 'ca', translations: {
  es: { title: 'Concierto', description: '', schedule: 'A las 19 h' },
  en: { title: 'Concert', description: '', schedule: 'At 19 h' },
} };
const response = (result = RESULT) => ({ ok: true, json: async () => ({ candidates: [{
  finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(result) }] },
}] }) });

test('adaptador: una petició JSON, clau en capçalera i resposta validada', async () => {
  const fetchImpl = jest.fn().mockResolvedValue(response());
  const client = createEventTranslator({ apiKey: 'test-key', model: 'test-model', fetchImpl });
  expect(await client.translate(TEXTS)).toEqual(RESULT);
  const [url, options] = fetchImpl.mock.calls[0];
  expect(url).toContain('models/test-model:generateContent');
  expect(url).not.toContain('test-key');
  expect(options.headers['x-goog-api-key']).toBe('test-key');
  expect(JSON.parse(options.body).contents[0].parts[0].text).toBe(JSON.stringify(TEXTS));
  expect(JSON.parse(options.body).generationConfig).toEqual({
    temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 4096,
    thinkingConfig: { thinkingBudget: 0 },
  });
  expect(options.signal).toBeDefined();
});

test.each([
  ['gemini-3.1-flash-lite', { thinkingLevel: 'minimal' }],
  ['gemini-2.5-flash-lite', { thinkingBudget: 0 }],
])('pensament segons el model %s, mantenint la temperatura', async (model, thinkingConfig) => {
  const fetchImpl = jest.fn().mockResolvedValue(response());
  await createEventTranslator({ apiKey: 'test-key', model, fetchImpl }).translate(TEXTS);
  expect(JSON.parse(fetchImpl.mock.calls[0][1].body).generationConfig).toMatchObject({
    temperature: 0, thinkingConfig,
  });
});

test('timeout configurable per entorn, amb 30000 ms per defecte', async () => {
  const before = process.env.EVENT_TRANSLATION_TIMEOUT_MS;
  const timeout = jest.spyOn(AbortSignal, 'timeout');
  const fetchImpl = jest.fn().mockResolvedValue(response());
  try {
    delete process.env.EVENT_TRANSLATION_TIMEOUT_MS;
    await createEventTranslator({ apiKey: 'test-key', fetchImpl }).translate(TEXTS);
    expect(timeout).toHaveBeenLastCalledWith(30000);
    process.env.EVENT_TRANSLATION_TIMEOUT_MS = '60000';
    await createEventTranslator({ apiKey: 'test-key', fetchImpl }).translate(TEXTS);
    expect(timeout).toHaveBeenLastCalledWith(60000);
  } finally {
    timeout.mockRestore();
    if (before === undefined) delete process.env.EVENT_TRANSLATION_TIMEOUT_MS;
    else process.env.EVENT_TRANSLATION_TIMEOUT_MS = before;
  }
});

test.each(['AbortError', 'TimeoutError'])('%s durant fetch continua sent UNAVAILABLE', async (name) => {
  const fetchImpl = jest.fn().mockRejectedValue(Object.assign(new Error('timeout'), { name }));
  const client = createEventTranslator({ apiKey: 'test-key', fetchImpl });
  await expect(client.translate(TEXTS)).rejects.toHaveProperty('code', 'UNAVAILABLE');
});

test('configuració per variables d’entorn i sense secrets als errors', () => {
  const before = { ...process.env };
  try {
    delete process.env.GEMINI_API_KEY;
    expect(() => createEventTranslator()).toThrow('MISSING_API_KEY');
    process.env.GEMINI_API_KEY = 'test-key';
    process.env.EVENT_TRANSLATION_MODEL = 'translation-model';
    expect(createEventTranslator()).toHaveProperty('translate');
    expect(() => createEventTranslator({ maxOutputTokens: 0 })).toThrow('INVALID_OUTPUT_LIMIT');
    expect(() => createEventTranslator({ maxOutputTokens: NaN })).toThrow('INVALID_OUTPUT_LIMIT');
    expect(() => createEventTranslator({ apiKey: '   ' })).toThrow('MISSING_API_KEY');
  } finally {
    process.env = before;
  }
});

test('model de traducció independent del model del xatbot', async () => {
  const before = { ...process.env };
  const fetchImpl = jest.fn().mockResolvedValue(response());
  try {
    delete process.env.EVENT_TRANSLATION_MODEL;
    process.env.GEMINI_MODEL = 'expensive-chat-model';
    await createEventTranslator({ apiKey: 'test-key', fetchImpl }).translate(TEXTS);
    expect(fetchImpl.mock.calls[0][0]).toContain('/gemini-3.1-flash-lite:generateContent');
    process.env.EVENT_TRANSLATION_MODEL = 'dedicated-flash-lite';
    await createEventTranslator({ apiKey: 'test-key', fetchImpl }).translate(TEXTS);
    expect(fetchImpl.mock.calls[1][0]).toContain('/dedicated-flash-lite:generateContent');
  } finally {
    process.env = before;
  }
});

test.each([
  [{ ok: false, status: 429 }, 'RATE_LIMIT'], [{ ok: false, status: 503 }, 'UNAVAILABLE'],
  [{ ok: true, json: async () => ({}) }, 'INVALID_RESPONSE'],
  [{ ok: true, json: async () => ({ candidates: [{ finishReason: 'MAX_TOKENS' }] }) }, 'INVALID_RESPONSE'],
  [{ ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP' }] }) }, 'INVALID_RESPONSE'],
  [response({ sourceLanguage: 'fr' }), 'INVALID_RESPONSE'],
  [response({ sourceLanguage: 'ca', translations: {} }), 'INVALID_RESPONSE'],
])('adapta errors HTTP o de resposta a un codi segur', async (value, code) => {
  const fetchImpl = jest.fn().mockResolvedValue(value);
  const client = createEventTranslator({ apiKey: 'test-key', fetchImpl });
  await expect(client.translate(TEXTS)).rejects.toHaveProperty('code', code);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test('xarxa o temps esgotat: un sol intent, sense exposar l’error original', async () => {
  const client = createEventTranslator({ apiKey: 'test-key', fetchImpl: async () => { throw new Error('secret'); } });
  await expect(client.translate(TEXTS)).rejects.toThrow('UNAVAILABLE');
});

test('valida camps obligatoris i impedeix inventar text als camps buits', () => {
  for (const title of [null, '', '  ']) {
    expect(() => validateTranslation({ ...RESULT, translations: { ...RESULT.translations, en: { ...RESULT.translations.en, title } } }, TEXTS)).toThrow('INVALID_RESPONSE');
  }
  expect(() => validateTranslation({ ...RESULT, translations: { ...RESULT.translations, en: { ...RESULT.translations.en, description: 'Inventat' } } }, TEXTS)).toThrow('INVALID_RESPONSE');
  expect(() => validateTranslation(null, TEXTS)).toThrow('INVALID_RESPONSE');
});

test('arguments de la comanda: backfill, dry-run, lots i límits', () => {
  expect(parseTranslationArgs(['--all', '--dry-run', '--batch-size', '12', '--rpm', '1', '--max-requests', '5'])).toEqual({ all: true, dryRun: true, batchSize: 12, requestsPerMinute: 1, maxRequests: 5 });
  expect(parseTranslationArgs([])).toMatchObject({ batchSize: 25, requestsPerMinute: 2, maxRequests: 10 });
  expect(() => parseTranslationArgs(['--rpm'])).toThrow('enter');
  expect(() => parseTranslationArgs(['--wat'])).toThrow('no admesa');
});

function commandContext() {
  const collection = {};
  const database = { connect: jest.fn(), disconnect: jest.fn(), connection: { db: { collection: jest.fn(() => collection) } } };
  const makeTranslator = jest.fn(() => ({ translate: jest.fn() }));
  const run = jest.fn().mockResolvedValue({ translated: 3 });
  const output = jest.fn();
  return { database, makeTranslator, run, output, env: { MONGO_URI: 'mongodb://127.0.0.1/test' } };
}

test('comanda real i dry-run comparteixen servei; desconnexió garantida', async () => {
  const c = commandContext();
  expect(await runTranslationCommand([], c)).toEqual({ translated: 3 });
  expect(c.makeTranslator).toHaveBeenCalledTimes(1);
  expect(c.database.connection.db.collection).toHaveBeenCalledWith('esdeveniments');
  expect(c.output).toHaveBeenCalledWith('{"translated":3}');
  await runTranslationCommand(['--dry-run'], c);
  expect(c.makeTranslator).toHaveBeenCalledTimes(1);
  expect(c.run.mock.calls[1][0]).toMatchObject({ dryRun: true, translator: null });
  c.run.mockRejectedValue(new Error('db failure'));
  await expect(runTranslationCommand([], c)).rejects.toThrow('db failure');
  expect(c.database.disconnect).toHaveBeenCalledTimes(3);
});

test('comanda rebutja configuració absent abans de connectar-se', async () => {
  const c = commandContext();
  await expect(runTranslationCommand([], { ...c, env: {} })).rejects.toThrow('MONGO_URI');
  expect(c.database.connect).not.toHaveBeenCalled();
});
