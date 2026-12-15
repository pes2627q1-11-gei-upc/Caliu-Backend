import { httpError } from './httpError.js';

export function acceptedTerms(version) {
  const current = process.env.TERMS_VERSION;
  if (!current) throw httpError(503, 'Versió de termes sense configurar', 'TERMS_NOT_CONFIGURED');
  // Own code so the app can tell this 400 apart from the rest (invalid data): if the version changed
  // while the user was signing up, it requests GET /auth/terms again and shows the terms again.
  if (version !== current) {
    throw httpError(400, 'Cal acceptar la versió vigent dels termes', 'TERMS_VERSION_MISMATCH');
  }
  return { version, acceptedAt: new Date() };
}

export function currentTerms() {
  const version = process.env.TERMS_VERSION;
  const url = process.env.TERMS_URL;
  if (!version || !URL.canParse(url) || new URL(url).protocol !== 'https:') {
    throw httpError(503, 'Termes sense configurar', 'TERMS_NOT_CONFIGURED');
  }
  return { version, url };
}
