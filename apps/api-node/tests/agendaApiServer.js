// API de Dades Obertes simulada (#281): un servidor HTTP local que fa de Socrata (Agenda Cultural) i un adaptador
// que fa de `context.http` d'Atlas. Serveix per provar els reintents i el registre de la ingesta amb errors de
// xarxa reals (connexió tallada, temps esgotat, cos tallat) i no només amb respostes simulades en memòria.
import http from 'node:http';
import { performance } from 'node:perf_hooks';

// Servidor que pagina `items` amb $limit/$offset, com Socrata. `script` són les respostes de les primeres
// peticions, en ordre; quan s'acaben, respon amb les dades. Cada element del guió pot ser:
//   { status, headers, body }  resposta HTTP (body és text)
//   { reset: true }            talla la connexió sense respondre
//   { delayMs }                respon amb les dades, però massa tard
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

// Capçalera amb majúscules per paraula, com les dona Atlas ("retry-after" -> "Retry-After").
const canonical = (name) => name.replace(/(^|-)([a-z])/g, (_, dash, c) => dash + c.toUpperCase());

// `context.http` d'Atlas apuntant al servidor simulat: manté el camí i la consulta de la URL del trigger.
// Com Atlas, llança si la connexió falla o s'esgota el temps, i retorna { statusCode, headers: {Nom: [valor]}, body }.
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
