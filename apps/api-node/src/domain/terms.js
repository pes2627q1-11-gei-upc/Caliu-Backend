import { httpError } from './httpError.js';

export function acceptedTerms(version) {
  const current = process.env.TERMS_VERSION;
  if (!current) throw httpError(503, 'Versió de termes sense configurar', 'TERMS_NOT_CONFIGURED');
  // Codi propi perquè l'app distingeixi aquest 400 de la resta (dades no vàlides): si la versió ha canviat
  // mentre l'usuari es registrava, torna a demanar GET /auth/terms i a mostrar els termes.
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
