import { httpError } from '../domain/httpError.js';
import { validateFields } from '../domain/userValidation.js';
import { INVALID_EVENT_IDS_MESSAGE, parseShareEventIds, shareLinkToApi } from '../domain/shareLink.js';
import { eventLanguage } from '../domain/eventLanguage.js';
import {
  DEFAULT_PAGE_LANGUAGE, PAGE_LANGUAGES, SHARE_PAGE_CSP, renderShareError, renderShareNotFound, renderSharePage,
} from '../domain/sharePage.js';
import { createShareLink, findPublicShareLink } from '../services/shareLinks.js';

// POST /share-links (#341, HU 238): creates a public link with a list of events chosen in the app.
// Responds 201 with the code, the URL to share and the saved events (those that exist, in the requested
// order). 400 if the list is not valid and 404 if none exists.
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

// GET /share-links/{code} (#342, HU 238): public query (without a session) of a shared link, for the page
// /s/{code} (#344) and the app (#346). Returns only public event data, never who created it (RNF-12).
// The title is translated with `lang` or Accept-Language, as in the event detail.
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

// Page language: the API's one and, if none is supported, Catalan. An invalid `lang` is no reason to
// show an error to whoever opens the link.
function pageLanguage(req, res) {
  try {
    const requested = eventLanguage(req, res);
    // The value from the list, not the one from the request: only known constants reach the HTML.
    return PAGE_LANGUAGES.find((language) => language === requested) ?? DEFAULT_PAGE_LANGUAGE;
  } catch {
    return DEFAULT_PAGE_LANGUAGE;
  }
}

// GET /s/{code} (#344, HU 238): public web page of the link, for those without the app. It always responds with HTML,
// also if the link does not exist (404) or the database fails (500).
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
    // Only the type: the message could include documents or the URI (as in middlewares/errorHandler.js).
    console.error('Error en mostrar un enllaç compartit:', err.name);
    return res.status(500).type('html').send(renderShareError(language));
  }
}
