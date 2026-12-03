import { invalid } from './userValidation.js';

export function acceptedTerms(version) {
  const current = process.env.TERMS_VERSION;
  if (!current) throw Object.assign(new Error('Versió de termes sense configurar'), { status: 503 });
  if (version !== current) throw invalid('Cal acceptar la versió vigent dels termes');
  return { version, acceptedAt: new Date() };
}
