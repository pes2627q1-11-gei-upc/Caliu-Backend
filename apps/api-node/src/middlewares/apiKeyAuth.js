import { createHash, timingSafeEqual } from 'node:crypto';

// Authentication of external clients (other PES teams, e.g. Xematrip) with an API
// key in the X-API-Key header (#212).
//
// Each client has its key in EXTERNAL_API_KEYS with the format "name:key", comma-separated,
// e.g. "xematrip:<key>". Adding a new client requires no code change.
// Without configured keys every request is rejected: the external API is never left open by mistake.

const CLIENT_NAME = /^[a-z0-9_-]+$/i;
const MIN_KEY_LENGTH = 32; // the same minimum as JWT_SECRET (config/auth.js)

// Fixed-size digest: timingSafeEqual requires two inputs of the same length.
const digest = (value) => createHash('sha256').update(value).digest();

export function parseApiKeys(value = '') {
  const clients = new Map();
  for (const entry of String(value).split(',').map((s) => s.trim()).filter(Boolean)) {
    const separator = entry.indexOf(':');
    const name = entry.slice(0, separator);
    const key = entry.slice(separator + 1);
    if (separator < 1 || !CLIENT_NAME.test(name) || key.length < MIN_KEY_LENGTH || clients.has(name)) {
      throw new Error('EXTERNAL_API_KEYS ha de tenir el format nom:clau separat per comes, '
        + 'amb noms únics i claus d\'almenys 32 caràcters');
    }
    clients.set(name, digest(key));
  }
  return clients;
}

export function createApiKeyAuth(clients = parseApiKeys(process.env.EXTERNAL_API_KEYS)) {
  return function requireApiKey(req, res, next) {
    const key = req.get('X-API-Key');
    if (!key) return res.status(401).json({ error: 'Cal una clau d\'API (capçalera X-API-Key)' });

    // Constant-time comparison without returning early: the response time reveals nothing.
    const received = digest(key);
    let client = null;
    for (const [name, expected] of clients) {
      if (timingSafeEqual(received, expected)) client = name;
    }
    if (!client) return res.status(401).json({ error: 'Clau d\'API no vàlida' });

    req.apiClient = client;
    return next();
  };
}
