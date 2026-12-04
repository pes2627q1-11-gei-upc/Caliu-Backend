import { httpError } from './httpError.js';
import { invalid } from './userValidation.js';

export function acceptedTerms(version) {
  const current = process.env.TERMS_VERSION;
  if (!current) throw httpError(503, 'Versió de termes sense configurar', 'TERMS_NOT_CONFIGURED');
  if (version !== current) throw invalid('Cal acceptar la versió vigent dels termes');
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
