// RNF-09 load test (Scalability) — Caliu
// Criterion: the system keeps the RNF-01 response times (p95 < 2 s) with 500 concurrent users.
//
// Run:
//   k6 run -e BASE_URL=http://localhost:3000 -e PROFILE=smoke load-tests/rnf09.js
//   k6 run -e BASE_URL=http://localhost:3000 -e PROFILE=load  load-tests/rnf09.js

import http from 'k6/http';
import crypto from 'k6/crypto';
import { check, group, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const PROFILE = __ENV.PROFILE || 'smoke';

// Real api-node routes (src/app.js and src/routes/events.routes.js)
const PATHS = {
  login: '/auth/login',
  nearby: '/events/nearby', // map -> ?lat=&lng=&radiusKm=&limit= (the app requests up to 250 for the clusters)
  list: '/events',          // paginated list -> ?page=&limit=
  search: '/events/search', // search in the title and tags -> ?q=
  detail: (id) => `/events/${id}`,
};

const CITIES = [
  { lat: 41.3874, lng: 2.1686 }, // Barcelona
  { lat: 41.9794, lng: 2.8214 }, // Girona
  { lat: 41.6176, lng: 0.6200 }, // Lleida
  { lat: 41.1189, lng: 1.2445 }, // Tarragona
  { lat: 41.5463, lng: 2.1086 }, // Sabadell
];

const KEYWORDS = ['teatre', 'concert', 'museu', 'cinema', 'festa', 'exposició', 'música'];

const PROFILES = {
  // 1 user for 1 minute: checks that the script and the routes work
  smoke: [
    { duration: '5s', target: 1 },
    { duration: '1m', target: 1 },
  ],
  // Ramp up to 500 users, hold for 3 minutes and ramp down
  load: [
    { duration: '1m', target: 100 },
    { duration: '2m', target: 500 },
    { duration: '3m', target: 500 },
    { duration: '1m', target: 0 },
  ],
};

export const options = {
  scenarios: {
    caliu: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: PROFILES[PROFILE],
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    // RNF-09 criterion applied to the whole API and, separately, to the map endpoint
    http_req_duration: ['p(95)<2000'],
    'http_req_duration{endpoint:nearby}': ['p(95)<2000'],
    // Fewer than 1% failed requests
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
  },
};

// Uniform value between 0 (inclusive) and 1 (exclusive), with the native k6 generator.
function random() {
  return new Uint32Array(crypto.randomBytes(4))[0] / 0x100000000;
}

function pick(arr) {
  return arr[Math.floor(random() * arr.length)];
}

function extractItems(body) {
  if (Array.isArray(body)) return body;
  if (body && typeof body === 'object') {
    return body.events || body.data || body.results || body.items || [];
  }
  return [];
}

// Runs only once before the test: wakes up the server and gets real IDs
export function setup() {
  const res = http.get(`${BASE_URL}${PATHS.list}?page=1&limit=50`, { timeout: '60s' });
  if (res.status !== 200) {
    throw new Error(`El llistat ha retornat ${res.status}. Revisa BASE_URL i PATHS.list`);
  }

  let ids = [];
  try {
    ids = extractItems(res.json()).map((e) => e._id || e.id).filter(Boolean);
  } catch (e) {
    console.warn('No s\'ha pogut llegir el JSON del llistat');
  }
  if (ids.length === 0) console.warn('Sense IDs d\'esdeveniments: no es provarà la fitxa de detall');

  // Optional: if the endpoints require a session, pass -e TEST_EMAIL=... -e TEST_PASSWORD=...
  let token = null;
  if (__ENV.TEST_EMAIL && __ENV.TEST_PASSWORD) {
    const login = http.post(
      `${BASE_URL}${PATHS.login}`,
      JSON.stringify({ email: __ENV.TEST_EMAIL, password: __ENV.TEST_PASSWORD }),
      { headers: { 'Content-Type': 'application/json' } },
    );
    if (login.status !== 200) throw new Error(`Login fallit (${login.status})`);
    token = login.json('token') || login.json('accessToken');
  }

  return { ids, token };
}

// Each virtual user repeats this route: map -> list -> search -> detail
export default function (data) {
  const headers = data.token ? { Authorization: `Bearer ${data.token}` } : {};
  const city = pick(CITIES);
  const lat = (city.lat + (random() - 0.5) * 0.05).toFixed(5);
  const lng = (city.lng + (random() - 0.5) * 0.05).toFixed(5);

  group('mapa: esdeveniments propers', () => {
    const r = http.get(`${BASE_URL}${PATHS.nearby}?lat=${lat}&lng=${lng}&radiusKm=5&limit=250`, {
      headers,
      tags: { endpoint: 'nearby' },
    });
    check(r, { 'nearby 200': (res) => res.status === 200 });
  });
  sleep(1 + random() * 2);

  group('llistat', () => {
    const page = 1 + Math.floor(random() * 3);
    const r = http.get(`${BASE_URL}${PATHS.list}?page=${page}&limit=20`, {
      headers,
      tags: { endpoint: 'list' },
    });
    check(r, { 'list 200': (res) => res.status === 200 });
  });
  sleep(1 + random() * 2);

  group('cerca', () => {
    const q = encodeURIComponent(pick(KEYWORDS));
    const r = http.get(`${BASE_URL}${PATHS.search}?q=${q}`, {
      headers,
      tags: { endpoint: 'search' },
    });
    check(r, { 'search 200': (res) => res.status === 200 });
  });
  sleep(1 + random() * 2);

  if (data.ids.length > 0) {
    group('fitxa', () => {
      const r = http.get(`${BASE_URL}${PATHS.detail(pick(data.ids))}`, {
        headers,
        // "name" groups all URLs with different IDs under a single metric
        tags: { endpoint: 'detail', name: 'GET /events/:id' },
      });
      check(r, { 'detail 200': (res) => res.status === 200 });
    });
    sleep(2 + random() * 3);
  }
}
