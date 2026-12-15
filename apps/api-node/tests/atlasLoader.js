// Loads docs/atlas/daily_agenda_sync.js as it is (it is the code pasted into Atlas, not a module).
// The file does `exports = async function () {...}` and expects `context` as an Atlas global; here
// it is evaluated inside a function that receives them as parameters and we return the pieces under test.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TRIGGER_PATH = fileURLToPath(new URL('../../../docs/atlas/daily_agenda_sync.js', import.meta.url));
const SOURCE = fs.readFileSync(TRIGGER_PATH, 'utf8');

const EXPORTED = [
  'normalizeItem', 'parseDate', 'parsePrice', 'hourFromSchedule', 'categorize', 'parsePlace',
  'slugToLabel', 'gencatTaxonomy', 'pickEventUrl', 'parseImages', 'cleanText', 'buildOperation',
  'EVENT_CATEGORIES', 'skipReason', 'planRetry', 'parseRetryAfterMs', 'REQUEST_RETRY_DELAYS_MS',
];

export function loadTrigger(context) {
  return new Function('exports', 'context', `${SOURCE}\nreturn { run: exports, ${EXPORTED.join(', ')} };`)(
    undefined,
    context,
  );
}

// Mocked Atlas context: records the requested URLs and the collections/writes made.
//   statuses : HTTP code of each request (200 by default); 'throw' simulates a reset connection.
//   headers  : headers of each response.
//   state    : initial `estatSincronitzacio` document (can be read afterwards in `calls.state`).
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
        // An error response consumes no page: the retry gets the same one.
        const body = statusCode === 200 ? (queue.shift() ?? []) : { error: statusCode };
        return { statusCode, headers: headers[n] ?? {}, body: { text: () => JSON.stringify(body) } };
      },
    },
  };
  return { context, calls };
}
