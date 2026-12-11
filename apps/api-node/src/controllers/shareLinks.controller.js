import { httpError } from '../domain/httpError.js';
import { validateFields } from '../domain/userValidation.js';
import { INVALID_EVENT_IDS_MESSAGE, parseShareEventIds, shareLinkToApi } from '../domain/shareLink.js';
import { eventLanguage } from '../domain/eventLanguage.js';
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
