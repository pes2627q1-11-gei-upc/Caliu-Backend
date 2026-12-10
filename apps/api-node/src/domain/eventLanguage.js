import { EVENT_LANGUAGES } from './eventTranslation.js';
import { QueryError } from './eventQuery.js';

// Idioma de resposta per als endpoints d'esdeveniments (llistat, cerca, detall, nearby,
// preferits, activitat, assistits, recomanacions i calendari).
export function eventLanguage(req, res) {
  res.vary('Accept-Language');
  if (req.query.lang !== undefined) {
    if (typeof req.query.lang !== 'string' || !EVENT_LANGUAGES.includes(req.query.lang)) {
      throw new QueryError('Paràmetre "lang" invàlid (ca, es o en)');
    }
    return req.query.lang;
  }
  const choices = (req.get('Accept-Language') ?? '').split(',').map((part) => {
    const [tag, ...params] = part.trim().toLowerCase().split(';');
    const quality = params.find((param) => param.trim().startsWith('q='));
    const raw = quality?.trim().slice(2);
    const q = raw === undefined ? 1 : /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(raw) ? Number(raw) : 0;
    return { language: tag.split('-')[0], q };
  });
  return choices.filter(({ language, q }) => EVENT_LANGUAGES.includes(language) && q > 0)
    .sort((a, b) => b.q - a.q)[0]?.language ?? null;
}
