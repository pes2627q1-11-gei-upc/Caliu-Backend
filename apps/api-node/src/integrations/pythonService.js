import { verifyAccessToken } from '../domain/auth.js';
import { httpError } from '../domain/httpError.js';

const DEFAULT_PYTHON_TIMEOUT_MS = 60_000;
// Shorter than the chat timeout: the app waits at most 30 s for the /health/chatbot response.
const PYTHON_HEALTH_TIMEOUT_MS = 25_000;
const MAX_PYTHON_TIMEOUT_MS = 300_000;

function pythonTimeoutMs() {
  const value = process.env.PYTHON_TIMEOUT_MS;
  if (value === undefined || value.trim() === '') return DEFAULT_PYTHON_TIMEOUT_MS;

  const timeout = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(timeout)
    || timeout < 1 || timeout > MAX_PYTHON_TIMEOUT_MS) {
    throw httpError(500, `PYTHON_TIMEOUT_MS ha de ser un enter entre 1 i ${MAX_PYTHON_TIMEOUT_MS}`);
  }
  return timeout;
}

function pythonUrl(path) {
  const base = process.env.PYTHON_SERVICE_URL;
  if (typeof base !== 'string' || !base.trim()) {
    throw httpError(500, 'Falta la variable d\'entorn PYTHON_SERVICE_URL');
  }
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw httpError(500, 'Ruta del servei Python no vàlida');
  }

  let baseUrl;
  let url;
  try {
    baseUrl = new URL(base);
    url = new URL(path, baseUrl);
  } catch {
    throw httpError(500, 'PYTHON_SERVICE_URL no vàlida');
  }
  if (!['http:', 'https:'].includes(baseUrl.protocol) || url.origin !== baseUrl.origin) {
    throw httpError(500, 'Ruta del servei Python no vàlida');
  }
  return url.toString();
}

// Codes Python can return with a 503 (#142). Only these are accepted and Node sets the message:
// the Python response body never reaches the app.
const PYTHON_UNAVAILABLE = {
  CHATBOT_UNAVAILABLE: 'El servei de xatbot no està disponible',
  EVENTS_UNAVAILABLE: 'El servei d\'esdeveniments no està disponible',
};

// Checks whether the Python service responds to its /health. It is the query made by GET /health/chatbot:
// the app must not know the Python URL (which has no authentication or CORS), only whether it works.
// It never throws: any error (configuration, network, timeout, unexpected response) is `false`.
export async function checkPythonHealth() {
  try {
    const response = await fetch(pythonUrl('/health'), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(PYTHON_HEALTH_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const payload = JSON.parse(await response.text());
    return payload?.status === 'ok';
  } catch {
    return false;
  }
}

export async function proxyToPython({ path, method = 'POST', token, body } = {}) {
  // The call must go behind requireAuth, which also checks the user and the session in MongoDB.
  verifyAccessToken(token);
  const url = pythonUrl(path);
  const timeout = pythonTimeoutMs();

  let response;
  let text;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    text = await response.text();
  } catch (err) {
    // `err` goes as the cause: the logs show whether it was a refused connection, DNS or a timeout.
    if (err?.name === 'TimeoutError') {
      throw httpError(504, 'El servei de xatbot ha tardat massa a respondre', 'CHATBOT_TIMEOUT', err);
    }
    throw httpError(503, 'El servei de xatbot no està disponible', 'CHATBOT_UNAVAILABLE', err);
  }

  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw httpError(502, 'El servei de xatbot ha fallat', 'CHATBOT_ERROR', { pythonStatus: response.status });
    }
  }
  if (!response.ok) {
    // Only the explicit cases of the contract are kept (OpenAPI, #143): 401 and the 503s with a known code.
    // Any other Python error (400, 404, 422, 500…) is unexpected for the app: 502 CHATBOT_ERROR.
    // The Python status goes to the logs (cause); the body never leaves Node.
    const cause = { pythonStatus: response.status };
    const unavailable = response.status === 503 && Object.hasOwn(PYTHON_UNAVAILABLE, payload?.code);
    if (unavailable) throw httpError(503, PYTHON_UNAVAILABLE[payload.code], payload.code, cause);
    if (response.status === 401) throw httpError(401, 'Sessió no vàlida');
    throw httpError(502, 'El servei de xatbot ha fallat', 'CHATBOT_ERROR', cause);
  }
  return payload;
}
