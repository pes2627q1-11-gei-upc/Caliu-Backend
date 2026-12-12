import { createHash } from 'node:crypto';
import { localParts } from './localTime.js';
import { safeUrl } from './shareLink.js';

// Pàgina web pública d'un enllaç compartit (#344, HU 238). Lògica pura: dades de la consulta pública (#342) -> HTML.
// No porta JavaScript ni cap recurs extern tret de les imatges dels esdeveniments, i tot el text s'escapa.

export const DEFAULT_PAGE_LANGUAGE = 'ca';

const TEXTS = {
  ca: {
    title: (n) => (n === 1 ? 'Un esdeveniment per a tu' : `${n} esdeveniments per a tu`),
    noneTitle: 'Aquest pla ja no està disponible',
    intro: 'T’han compartit aquest pla amb Caliu, l’agenda cultural de Catalunya.',
    past: 'Ja ha passat',
    missing: 'Aquest esdeveniment ja no està disponible.',
    official: 'Web oficial',
    newTab: '(s’obre en una pestanya nova)',
    notFoundTitle: 'Enllaç no trobat',
    notFound: 'Aquest enllaç no existeix o està incomplet. Demana a qui te l’ha enviat que el torni a compartir.',
    errorTitle: 'No s’ha pogut carregar',
    error: 'Hi ha hagut un problema en carregar els esdeveniments. Torna-ho a provar d’aquí a uns minuts.',
  },
  es: {
    title: (n) => (n === 1 ? 'Un evento para ti' : `${n} eventos para ti`),
    noneTitle: 'Este plan ya no está disponible',
    intro: 'Te han compartido este plan con Caliu, la agenda cultural de Cataluña.',
    past: 'Ya ha pasado',
    missing: 'Este evento ya no está disponible.',
    official: 'Web oficial',
    newTab: '(se abre en una pestaña nueva)',
    notFoundTitle: 'Enlace no encontrado',
    notFound: 'Este enlace no existe o está incompleto. Pide a quien te lo ha enviado que lo vuelva a compartir.',
    errorTitle: 'No se ha podido cargar',
    error: 'Ha habido un problema al cargar los eventos. Vuelve a intentarlo en unos minutos.',
  },
  en: {
    title: (n) => (n === 1 ? 'An event for you' : `${n} events for you`),
    noneTitle: 'This plan is no longer available',
    intro: 'Someone shared this plan with you from Caliu, the cultural agenda of Catalonia.',
    past: 'Already over',
    missing: 'This event is no longer available.',
    official: 'Official website',
    newTab: '(opens in a new tab)',
    notFoundTitle: 'Link not found',
    notFound: 'This link does not exist or is incomplete. Ask the person who sent it to share it again.',
    errorTitle: 'Could not load',
    error: 'There was a problem loading the events. Please try again in a few minutes.',
  },
};

const LOCALES = { ca: 'ca-ES', es: 'es-ES', en: 'en-GB' };
export const PAGE_LANGUAGES = Object.freeze(Object.keys(LOCALES));

// Colors de l'app (lib/theme/caliu_colors.dart del frontend).
const STYLE = `
*{box-sizing:border-box}
body{margin:0;background:#f3ede3;color:#2a1515;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{background:#3d1f1f;color:#fff;padding:24px 16px}
header div,main{max-width:640px;margin:0 auto}
.brand{margin:0 0 8px;font-weight:700;color:#f7c33c}
h1{margin:0;font-size:1.5rem;line-height:1.25}
header p:last-child{margin:8px 0 0}
main{padding:16px}
ul{list-style:none;margin:0;padding:0}
li{background:#fff;border:1px solid #e0d5c0;border-radius:14px;margin:0 0 16px;overflow:hidden}
li.past,li.missing{background:#f7f2ea}
img{display:block;width:100%;height:180px;object-fit:cover;background:#e0d5c0}
li.past img{filter:grayscale(1);opacity:.7}
.body{padding:16px}
h2{margin:0 0 8px;font-size:1.15rem;line-height:1.3;overflow-wrap:anywhere}
.body p{margin:0 0 4px;color:#6b5e55}
.badge{display:inline-block;margin:0 0 8px;padding:2px 10px;border:1px solid #6b5e55;border-radius:20px;font-size:.8rem;font-weight:700;color:#6b5e55}
a{display:inline-block;margin-top:8px;padding:10px 18px;border-radius:24px;background:#c62828;color:#fff;font-weight:700;text-decoration:none}
a:focus-visible{outline:3px solid #f7c33c;outline-offset:2px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
`;

// Cap script, formulari ni marc; només aquest full d'estils (pel seu hash) i imatges per HTTPS.
export const SHARE_PAGE_CSP = [
  "default-src 'none'",
  `style-src 'sha256-${createHash('sha256').update(STYLE).digest('base64')}'`,
  'img-src https:',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ENTITIES[char]);

// Data en hora de Barcelona. Un dia: «dissabte, 26 de desembre del 2026»; uns quants: primer i últim dia. L'hora
// d'inici només surt si la font la dona (els actes sense hora es desen a les 00:00, vegeu localTime.js).
export function formatEventDate({ startDate, endDate }, language = DEFAULT_PAGE_LANGUAGE) {
  const format = (date, options) => new Intl.DateTimeFormat(LOCALES[language], { timeZone: 'Europe/Madrid', ...options }).format(date);
  const day = { day: 'numeric', month: 'long', year: 'numeric' };
  const start = localParts(startDate);
  const end = localParts(endDate);
  if (start.year !== end.year || start.month !== end.month || start.day !== end.day) {
    return `${format(startDate, day)} – ${format(endDate, day)}`;
  }
  const text = format(startDate, { weekday: 'long', ...day });
  return start.hour === 0 && start.minute === 0 ? text : `${text}, ${format(startDate, { hour: '2-digit', minute: '2-digit' })}`;
}

function eventItem(event, texts, language) {
  if (event.status === 'missing') return `<li class="missing"><div class="body"><p>${texts.missing}</p></div></li>`;
  const image = safeUrl(event.imageUrl, ['https:']);
  const official = safeUrl(event.officialUrl);
  const place = [event.address, event.municipality].filter(Boolean).join(', ');
  return [
    `<li class="${event.status === 'past' ? 'past' : 'upcoming'}">`,
    image ? `<img src="${escapeHtml(image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '',
    '<div class="body">',
    event.status === 'past' ? `<span class="badge">${texts.past}</span>` : '',
    `<h2>${escapeHtml(event.title)}</h2>`,
    `<p>${escapeHtml(formatEventDate(event, language))}</p>`,
    place ? `<p>${escapeHtml(place)}</p>` : '',
    official ? `<a href="${escapeHtml(official)}" target="_blank" rel="noopener noreferrer">${texts.official}<span class="sr"> ${texts.newTab}</span></a>` : '',
    '</div></li>',
  ].join('');
}

function page({ language, title, intro, body = '', meta = '' }) {
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title} · Caliu</title>
${meta}<style>${STYLE}</style>
</head>
<body>
<header><div><p class="brand">Caliu</p><h1>${title}</h1><p>${intro}</p></div></header>
<main>${body}</main>
</body>
</html>
`;
}

// Pàgina de l'enllaç. Les etiquetes Open Graph són les de la vista prèvia de WhatsApp i similars. El títol només
// compta els esdeveniments que encara existeixen; si ja no en queda cap, ho diu.
export function renderSharePage(link, language = DEFAULT_PAGE_LANGUAGE) {
  const texts = TEXTS[language];
  const available = link.events.filter(({ status }) => status !== 'missing');
  const title = available.length ? texts.title(available.length) : texts.noneTitle;
  const image = available.map(({ imageUrl }) => safeUrl(imageUrl, ['https:'])).find(Boolean);
  const description = available.slice(0, 3).map((event) => event.title).join(' · ') || texts.intro;
  const meta = [
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Caliu">',
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    image ? `<meta property="og:image" content="${escapeHtml(image)}">` : '',
  ].filter(Boolean).map((tag) => `${tag}\n`).join('');
  const body = `<ul>${link.events.map((event) => eventItem(event, texts, language)).join('')}</ul>`;
  return page({ language, title, intro: texts.intro, body, meta });
}

export function renderShareNotFound(language = DEFAULT_PAGE_LANGUAGE) {
  const { notFoundTitle, notFound } = TEXTS[language];
  return page({ language, title: notFoundTitle, intro: notFound });
}

export function renderShareError(language = DEFAULT_PAGE_LANGUAGE) {
  const { errorTitle, error } = TEXTS[language];
  return page({ language, title: errorTitle, intro: error });
}
