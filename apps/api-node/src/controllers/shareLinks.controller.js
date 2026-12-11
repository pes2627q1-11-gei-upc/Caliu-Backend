import { httpError } from '../domain/httpError.js';
import { validateFields } from '../domain/userValidation.js';
import { INVALID_EVENT_IDS_MESSAGE, parseShareEventIds, shareLinkToApi } from '../domain/shareLink.js';
import { eventLanguage } from '../domain/eventLanguage.js';
import {
  DEFAULT_PAGE_LANGUAGE, PAGE_LANGUAGES, SHARE_PAGE_CSP, renderShareError, renderShareNotFound, renderSharePage,
} from '../domain/sharePage.js';
import { createShareLink, findPublicShareLink } from '../services/shareLinks.js';

// POST /share-links (#341, HU 238): crea un enllaç públic amb una llista d'esdeveniments triats a l'app.
// Respon 201 amb el codi, la URL per compartir i els esdeveniments desats (els que existeixen, en l'ordre
// demanat). 400 si la llista no és vàlida i 404 si no n'existeix cap.
export async function postShareLink(req, res, next) {
  try {
    validateFields(req.body, ['eventIds']);
    const eventIds = parseShareEventIds(req.body.eventIds);
    if (!eventIds) throw httpError(400, INVALID_EVENT_IDS_MESSAGE, 'INVALID_EVENT_IDS');
    const link = await createShareLink(eventIds, req.user._id);
    if (!link) throw httpError(404, 'Cap dels esdeveniments existeix', 'EVENTS_NOT_FOUND');
    res.status(201).json(shareLinkToApi(link));
  } catch (err) {
    next(err);
  }
}

// GET /share-links/{code} (#342, HU 238): consulta pública (sense sessió) d'un enllaç compartit, per a la pàgina
// /s/{code} (#344) i l'app (#346). Retorna només dades públiques dels esdeveniments, mai qui l'ha creat (RNF-12).
// El títol es tradueix amb `lang` o Accept-Language, com al detall d'un esdeveniment.
export async function getShareLink(req, res, next) {
  try {
    const language = eventLanguage(req, res);
    const link = await findPublicShareLink(req.params.code, { language });
    if (!link) throw httpError(404, 'Enllaç no trobat', 'SHARE_LINK_NOT_FOUND');
    res.json(link);
  } catch (err) {
    next(err);
  }
}

// Idioma de la pàgina: el de l'API i, si no n'hi ha cap d'admès, català. Un `lang` no vàlid no és motiu per
// ensenyar un error a qui obre l'enllaç.
function pageLanguage(req, res) {
  try {
    const requested = eventLanguage(req, res);
    // El valor de la llista, no el de la petició: a l'HTML només hi arriben constants conegudes.
    return PAGE_LANGUAGES.find((language) => language === requested) ?? DEFAULT_PAGE_LANGUAGE;
  } catch {
    return DEFAULT_PAGE_LANGUAGE;
  }
}

// GET /s/{code} (#344, HU 238): pàgina web pública de l'enllaç, per a qui no té l'app. Sempre respon HTML, també
// si l'enllaç no existeix (404) o falla la base de dades (500).
export async function getSharePage(req, res) {
  const language = pageLanguage(req, res);
  res.set({
    'Content-Security-Policy': SHARE_PAGE_CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-cache',
  });
  try {
    const link = await findPublicShareLink(req.params.code, { language });
    if (!link) return res.status(404).type('html').send(renderShareNotFound(language));
    return res.type('html').send(renderSharePage(link, language));
  } catch (err) {
    // Només el tipus: el missatge podria incloure documents o la URI (com a middlewares/errorHandler.js).
    console.error('Error en mostrar un enllaç compartit:', err.name);
    return res.status(500).type('html').send(renderShareError(language));
  }
}
