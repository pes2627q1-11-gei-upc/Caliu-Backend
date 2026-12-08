// Carrega docs/atlas/daily_agenda_sync.js tal com és (és el codi que s'enganxa a Atlas, no un mòdul).
// El fitxer fa `exports = async function () {...}` i espera `context` com a global d'Atlas; aquí
// s'avalua dins d'una funció que els rep per paràmetre i en retornem les peces que es proven.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TRIGGER_PATH = fileURLToPath(new URL('../../../docs/atlas/daily_agenda_sync.js', import.meta.url));
const SOURCE = fs.readFileSync(TRIGGER_PATH, 'utf8');

const EXPORTED = [
  'normalizeItem', 'parseDate', 'parsePrice', 'hourFromSchedule', 'categorize', 'parsePlace',
  'slugToLabel', 'gencatTaxonomy', 'pickEventUrl', 'parseImages', 'cleanText', 'buildOperation',
  'EVENT_CATEGORIES', 'skipReason', 'planRetry', 'parseRetryAfterMs', 'REQUEST_RETRY_DELAYS_MS',
];

// `setTimeout` substitueix el global dins del trigger (#279): per defecte les esperes dels reintents no esperen,
// i un test el pot passar per registrar-les, p. ex. (fn, ms) => { waits.push(ms); fn(); }.
const immediate = (fn) => fn();
export function loadTrigger(context, { setTimeout = immediate } = {}) {
  return new Function('exports', 'context', 'setTimeout', `${SOURCE}\nreturn { run: exports, ${EXPORTED.join(', ')} };`)(
    undefined,
    context,
    setTimeout,
  );
}

// Context d'Atlas simulat: registra les URLs demanades i les col·leccions/escriptures fetes.
//   statuses : codi HTTP de cada petició (200 per defecte); 'throw' simula una connexió tallada.
//   headers  : capçaleres de cada resposta.
//   state    : document inicial de `estatSincronitzacio` (es pot llegir després a `calls.state`).
export function fakeContext(pages, { statuses = [], headers = [], state = null } = {}) {
  const calls = { urls: [], dbs: [], collections: [], bulk: [], stateWrites: [], state };
  const eventsCol = {
    bulkWrite: async (operations, options) => {
      calls.bulk.push({ operations, options });
      return { upsertedCount: operations.length, modifiedCount: 0 };
    },
  };
  const stateCol = {
    findOne: async (filter) => (calls.state && calls.state._id === filter._id ? { ...calls.state } : null),
    updateOne: async (filter, update, options) => {
      calls.stateWrites.push({ filter, update, options });
      calls.state = { ...(calls.state ?? {}), _id: filter._id, ...update.$set };
      return { matchedCount: 1 };
    },
  };
  const queue = [...pages];
  const context = {
    services: {
      get: (name) =>
        name === 'Caliu'
          ? {
            db: (d) => {
              calls.dbs.push(d);
              return {
                collection: (c) => {
                  calls.collections.push(c);
                  return c === 'estatSincronitzacio' ? stateCol : eventsCol;
                },
              };
            },
          }
          : null,
    },
    http: {
      get: async ({ url }) => {
        calls.urls.push(url);
        const n = calls.urls.length - 1;
        const statusCode = statuses[n] ?? 200;
        if (statusCode === 'throw') throw new Error('timeout');
        // Una resposta d'error no consumeix cap pàgina: el reintent rep la mateixa.
        const body = statusCode === 200 ? (queue.shift() ?? []) : { error: statusCode };
        return { statusCode, headers: headers[n] ?? {}, body: { text: () => JSON.stringify(body) } };
      },
    },
  };
  return { context, calls };
}
