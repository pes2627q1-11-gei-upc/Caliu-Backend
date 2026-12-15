// Mocked Open Data API (#281): a local HTTP server acting as Socrata (Agenda Cultural) and an adapter
// acting as Atlas's `context.http`. It is used to test ingestion retries and logging with real
// network errors (connection reset, timeout, truncated body) and not only with in-memory mocked responses.
import http from 'node:http';
import { performance } from 'node:perf_hooks';

// Server that paginates `items` with $limit/$offset, like Socrata. `script` are the responses to the first
// requests, in order; when they run out, it responds with the data. Each script item can be:
//   { status, headers, body }  HTTP response (body is text)
//   { reset: true }            resets the connection without responding
//   { delayMs }                responds with the data, but too late
export async function startAgendaApi(items) {
  const requests = [];
  let script = [];
  const page = (query) => {
    const limit = Number(query.get('$limit') ?? 1000);
    const offset = Number(query.get('$offset') ?? 0);
    return JSON.stringify(items.slice(offset, offset + limit));
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push({ at: performance.now(), path: url.pathname, query: url.searchParams });
    const step = script.shift();
    if (step?.reset) {
      req.socket.destroy();
      return;
    }
    const reply = () => {
      if (res.destroyed) return;
      if (step?.status) {
        res.writeHead(step.status, { 'Content-Type': 'application/json', ...step.headers });
        res.end(step.body ?? '');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(page(url.searchParams));
    };
    if (step?.delayMs) setTimeout(reply, step.delayMs);
    else reply();
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    script: (steps) => { script = [...steps]; },
    reset: () => { requests.length = 0; script = []; },
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
  };
}

// Header capitalized per word, as Atlas gives them ("retry-after" -> "Retry-After").
const canonical = (name) => name.replace(/(^|-)([a-z])/g, (_, dash, c) => dash + c.toUpperCase());

// Atlas's `context.http` pointing at the mocked server: keeps the path and query of the trigger URL.
// Like Atlas, it throws if the connection fails or times out, and returns { statusCode, headers: {Name: [value]}, body
// }.
export function atlasHttp(api, { timeoutMs = 1000 } = {}) {
  return {
    get: ({ url }) => new Promise((resolve, reject) => {
      const source = new URL(url);
      const req = http.get(new URL(source.pathname + source.search, api.origin), (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const headers = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [canonical(k), [].concat(v)]));
          resolve({ statusCode: res.statusCode, headers, body: { text: () => text } });
        });
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error(`timeout de ${timeoutMs} ms`)));
      req.on('error', reject);
    }),
  };
}
