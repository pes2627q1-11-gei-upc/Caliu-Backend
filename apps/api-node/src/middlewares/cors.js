// CORS for Flutter Web (testing from the browser).
//
// The Android app does not need it: CORS is only applied by browsers. That is why it is
// disabled by default and only enabled for the origins in CORS_ORIGINS (comma-separated),
// e.g. "http://localhost:5000,https://pes2627q1-11-gei-upc.github.io".
//
// Own implementation (without the `cors` package) because only an origin allowlist is needed.

const ALLOWED_METHODS = 'GET,POST,PUT,PATCH,DELETE,OPTIONS';
const ALLOWED_HEADERS = 'Authorization,Content-Type';
const MAX_AGE_SECONDS = '600';

export function parseOrigins(value = '') {
  return String(value)
    .split(',')
    .map((s) => {
      let origin = s.trim();
      while (origin.endsWith('/')) origin = origin.slice(0, -1);
      return origin;
    })
    .filter(Boolean);
}

export function createCors(origins = parseOrigins(process.env.CORS_ORIGINS)) {
  const allowed = new Set(origins);

  return function cors(req, res, next) {
    const origin = req.headers.origin;
    if (!origin || !allowed.has(origin)) return next();

    // The origin is only reflected after validating it against the allowed Set.
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.append('Vary', 'Origin');

    // Preflight: the browser asks before sending Authorization or JSON.
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', ALLOWED_METHODS);
      res.setHeader('Access-Control-Allow-Headers', ALLOWED_HEADERS);
      res.setHeader('Access-Control-Max-Age', MAX_AGE_SECONDS);
      return res.sendStatus(204);
    }
    return next();
  };
}
