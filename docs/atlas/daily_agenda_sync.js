// Atlas App Services -> Triggers -> daily_agenda_sync (Scheduled, cron "*/30 4-6 * * *" = every 30 min from 04:00 to 06:30
// UTC) Versioned copy. If the trigger is changed in Atlas, also update this file.
//
// OFF-PEAK HOURS: the download happens at dawn so as not to overload the Generalitat servers. The first
// attempt is at 04:00 UTC. If the API responds saturated, it is rescheduled later within the same window (see
// "retries" below); the other cron runs do nothing if today has already been synced.
// Within each run, a request that fails due to saturation or connection is retried right away with a
// growing wait (2, 4 and 8 s), with at most 3 retries per run; if that is not enough, the ingestion is
// cancelled without writing anything and rescheduled (see "in-run retries").
// LOGGING: each error leaves an error line in the logs and each run ends with a summary, which is also saved in
// `estatSincronitzacio` (`ultimaExecucio` and `historial`). See "ingestion log".
//
// SINGLE COLLECTION: this trigger writes directly to `Caliu.esdeveniments` with the SAME
// schema that api-node reads (apps/api-node/src/models/Event.js): code, title, startDate,
// categories, numeric price, images with full URL, etc. There is no intermediate step anymore: the
// Python ingestion (app/ingest) and the `events` collection have been removed.
//
// The normalization (text cleanup, dates in Barcelona time, price, images, categories...) is
// the JavaScript port of the old python-service/app/ingest/{normalize,categories}.py.
// tests/atlasSync.test.js checks it against "golden" cases generated with that Python code.
//
// IMPORTANT: EVENT_CATEGORIES must be identical to apps/api-node/src/domain/eventCategories.js
// (the test checks it).
//
// DATES: the source (Socrata) gives `data_inici` as "2026-10-24T22:00:00.000", that is LOCAL Barcelona
// time without a zone. Here it is read as such and stored as the correct UTC instant.
// The summer/winter time calculation is manual (EU: last Sunday of March/October at 01:00 UTC)
// so there is no need to depend on `Intl` or on the server's time zone.

// ---------------------------------------------------------------- configuration
const SOURCE_URL = "https://analisi.transparenciacatalunya.cat/resource/rhpv-yr4f.json";
const WINDOW_DAYS = 7; // CHANGE to see beyond one week
const PAGE_SIZE = 1000;
const MAX_PAGES = 20; // safeguard: 20,000 events at most
const BATCH_SIZE = 500;
// Fields that only make sense if the source has them: if they disappear, they must be deleted.
const OPTIONAL_FIELDS = ["location", "price"];

const IMAGE_BASE = "https://agenda.cultura.gencat.cat"; // `cultura.gencat.cat` returns 404 for these resources
// Approximate bounds of Catalonia: coordinates outside them are almost certainly source errors.
const LAT_RANGE = [40.4, 42.95];
const LNG_RANGE = [0.1, 3.4];
const MAX_EVENT_SPAN_DAYS = 3 * 366; // long exhibitions yes; year 2924 no
// Possible start years: outside them they are source errors ("0203-06-10", "9999-09-09") and are discarded.
const MIN_START_YEAR = 2000;
const MAX_START_YEAR = 2100;
// Official agenda code (e.g. "20260430004"): it is the upsert key.
const VALID_CODE = /^[A-Za-z0-9_-]{1,64}$/;
const DESC_MIN_HITS = 2; // matches needed in the description to assign a category

// ---------------------------------------------------------------- categories
const EVENT_CATEGORIES = [
  "Música",
  "Teatre",
  "Gastronomia",
  "Arts",
  "Esports",
  "Menjar i beguda",
  "Nit",
  "Tallers",
  "Comèdia",
  "A l'aire lliure",
];

// Keywords (without accents, lowercase). By default they match as a word PREFIX
// ("concert" -> concert, concerts, concertino). If they end in "$" they must be the exact word.
//   KEYWORDS    : count in the title/tags and in the description
//   TITLE_ONLY  : too ambiguous for the description, they only count in the title/tags
const KEYWORDS = {
  "Música": ["musica", "music$", "musics$", "concert", "jazz", "cobla", "cantada", "havaner", "orquestra",
    "simfonic", "cantautor", "recital", "orgue", "flamenc", "rock$", "dj$", "opera$", "banda$"],
  "Teatre": ["teatre", "titelles", "marionet", "pallass", "circ$", "circense", "dramatitz", "obra de teatre"],
  "Gastronomia": ["gastronom", "tapes$", "formatge", "cuina$", "degustaci", "tast$", "tasts$", "vins$", "vi$", "cervesa", "vermut"],
  "Menjar i beguda": ["gastronom", "tapes$", "formatge", "degustaci", "tast$", "tasts$", "vins$", "vi$", "cervesa", "vermut", "brunch"],
  "Arts": ["exposici", "fotograf", "cinema", "film", "pellicul", "documental", "dansa", "pintura", "escultura",
    "ceramica", "museu", "patrimoni", "arqueolog", "galeria", "art$", "arts$", "artista", "il lustraci",
    "literatura", "poesia", "cultura popular", "castellers", "gegants", "trencadis", "arquitectura"],
  "Esports": ["esport", "cursa", "caminada", "ciclis", "futbol", "senderisme", "triatl", "marato", "escalada", "natacio"],
  "Tallers": ["taller", "curs$", "cursos$", "masterclass", "formacio"],
  "Comèdia": ["comedia", "monoleg", "humor", "stand up", "standup"],
  "A l'aire lliure": ["aire lliure", "platja", "muntanya", "excursi", "senderisme", "a la fresca", "parc natural"],
};
const TITLE_ONLY = {
  "Teatre": ["espectacle"],
  "Arts": ["mostra"],
  "Tallers": ["activitat familiar"],
  "A l'aire lliure": ["ruta", "passeig"],
};
// A "festival" or a "cicle" without further clues is NOT enough to classify: they are too generic.

const COMARQUES = {
  "alt-camp": "Alt Camp", "alt-emporda": "Alt Empordà", "alt-penedes": "Alt Penedès",
  "alt-urgell": "Alt Urgell", "alta-ribagorca": "Alta Ribagorça", "anoia": "Anoia",
  "bages": "Bages", "baix-camp": "Baix Camp", "baix-ebre": "Baix Ebre",
  "baix-emporda": "Baix Empordà", "baix-llobregat": "Baix Llobregat",
  "baix-penedes": "Baix Penedès", "barcelones": "Barcelonès", "bergueda": "Berguedà",
  "cerdanya": "Cerdanya", "conca-de-barbera": "Conca de Barberà", "garraf": "Garraf",
  "garrigues": "Garrigues", "garrotxa": "Garrotxa", "girones": "Gironès",
  "maresme": "Maresme", "montsia": "Montsià", "noguera": "Noguera", "osona": "Osona",
  "pallars-jussa": "Pallars Jussà", "pallars-sobira": "Pallars Sobirà",
  "pla-d-urgell": "Pla d'Urgell", "pla-de-l-estany": "Pla de l'Estany",
  "priorat": "Priorat", "ribera-d-ebre": "Ribera d'Ebre", "ripolles": "Ripollès",
  "segarra": "Segarra", "segria": "Segrià", "selva": "Selva", "solsones": "Solsonès",
  "tarragones": "Tarragonès", "terra-alta": "Terra Alta", "urgell": "Urgell",
  "val-d-aran": "Val d'Aran", "valles-occidental": "Vallès Occidental",
  "valles-oriental": "Vallès Oriental", "moianes": "Moianès",
  "lluces": "Lluçanès",
};

const TAG_LABELS = {
  "concerts": "Concerts", "musica": "Música", "musica-classica": "Música clàssica",
  "jazz": "Jazz", "teatre": "Teatre", "dansa": "Dansa", "exposicions": "Exposicions",
  "cinema": "Cinema", "festes-populars": "Festes populars", "familiar": "Família",
  "infantil": "Infantil", "tallers": "Tallers", "cultura-popular-i-tradicional": "Cultura popular",
  "literatura": "Literatura", "cicles": "Cicles", "fires": "Fires",
  "festivals-i-mostres": "Festivals i mostres", "rutes-i-visites": "Rutes i visites",
  "activitats-virtuals": "Activitats virtuals", "conferencies": "Conferències", "festes": "Festes",
  "gegants": "Gegants", "espectacles": "Espectacles", "divulgacio": "Divulgació",
};

const PARTICLES = ["de", "del", "dels", "la", "les", "el", "els", "i", "al", "a", "en", "sa", "ses", "es"];

// Common HTML entities in descriptions (subset; unknown ones are left as is).
const HTML_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "©", reg: "®", deg: "°",
  laquo: "«", raquo: "»", hellip: "…", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“",
  rdquo: "”", euro: "€", middot: "·", bull: "•", times: "×",
  agrave: "à", aacute: "á", acirc: "â", auml: "ä", egrave: "è", eacute: "é", ecirc: "ê", euml: "ë",
  igrave: "ì", iacute: "í", icirc: "î", iuml: "ï", ograve: "ò", oacute: "ó", ocirc: "ô", ouml: "ö",
  ugrave: "ù", uacute: "ú", ucirc: "û", uuml: "ü", ccedil: "ç", ntilde: "ñ",
  Agrave: "À", Aacute: "Á", Acirc: "Â", Auml: "Ä", Egrave: "È", Eacute: "É", Ecirc: "Ê", Euml: "Ë",
  Igrave: "Ì", Iacute: "Í", Icirc: "Î", Iuml: "Ï", Ograve: "Ò", Oacute: "Ó", Ocirc: "Ô", Ouml: "Ö",
  Ugrave: "Ù", Uacute: "Ú", Ucirc: "Û", Uuml: "Ü", Ccedil: "Ç", Ntilde: "Ñ", szlig: "ß",
};

// ---------------------------------------------------------------- text helpers
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripAccents(text) {
  return String(text)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g, "");
}

function unescapeHtml(text) {
  return text.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/g, (whole, body) => {
    if (body[0] === "#") {
      const cp = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      if (!cp || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return "\ufffd";
      return String.fromCodePoint(cp);
    }
    return Object.prototype.hasOwnProperty.call(HTML_ENTITIES, body) ? HTML_ENTITIES[body] : whole;
  });
}

// Characters that are not visible but break searches and comparisons: zero width, soft hyphen, BOM and
// control characters (except the line break).
const INVISIBLE_CHARS = /[\u200b-\u200d\u2060\ufeff\u00ad\u0000-\u0008\u000b\u000e-\u001f\u007f]/g;
// Non-breaking spaces and other Unicode spaces: treated as a normal space.
const UNICODE_SPACES = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g;

// Strips HTML, decodes entities (&amp;...), unifies the Unicode encoding (NFC), removes invisible
// characters and normalizes spaces and line breaks.
function cleanText(value) {
  if (value === null || value === undefined) return "";
  let text = String(value).replace(/<br\s*\/?>|<\/p>/gi, "\n");
  text = text.replace(/<[^>]+>/g, "");
  text = unescapeHtml(text).normalize("NFC");
  text = text.replace(/\r\n?/g, "\n").replace(INVISIBLE_CHARS, "").replace(UNICODE_SPACES, " ");
  text = text.replace(/[ \t\f\v]+/g, " ");
  text = text.replace(/ *\n */g, "\n"); // without spaces at the start or end of each line
  text = text.replace(/\n{2,}/g, "\n\n");
  return text.trim();
}

function capitalize(w) {
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}

// 'vilafranca-del-penedes' -> 'Vilafranca del Penedes' (the accents CANNOT be recovered).
function slugToLabel(slugIn) {
  const slug = slugIn.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(TAG_LABELS, slug)) return TAG_LABELS[slug];
  const words = slug.split(/[-_\s]+/);
  const out = [];
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if ((w === "l" || w === "d") && i + 1 < words.length) { // l-hospitalet -> L'Hospitalet
      out.push(`${w === "l" ? "L" : w}'${capitalize(words[i + 1])}`);
      i += 2;
      continue;
    }
    out.push(PARTICLES.indexOf(w) !== -1 && out.length > 0 ? w : capitalize(w));
    i += 1;
  }
  return out.join(" ");
}

function splitList(value) {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  return String(value).split(",").map((s) => s.trim()).filter(Boolean);
}

function lastSlug(value) {
  if (!value) return "";
  const parts = String(value).trim().replace(/^\/+|\/+$/g, "").split("/");
  return parts[parts.length - 1];
}

// ---------------------------------------------------------------- dates (Barcelona time)
const HOUR_MS = 3600000;

function lastSundayOfMonth(year, monthIndex) {
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0));
  return lastDay.getUTCDate() - lastDay.getUTCDay();
}

// Offset of Europe/Madrid from UTC (in hours) at the instant `utcMs`: 2 in summer, 1 in winter.
function madridOffsetHours(utcMs) {
  const year = new Date(utcMs).getUTCFullYear();
  const dstStart = Date.UTC(year, 2, lastSundayOfMonth(year, 2), 1); // last Sunday of March, 01:00 UTC
  const dstEnd = Date.UTC(year, 9, lastSundayOfMonth(year, 9), 1); // last Sunday of October, 01:00 UTC
  return utcMs >= dstStart && utcMs < dstEnd ? 2 : 1;
}

// Barcelona local time (components) -> UTC instant in ms.
// Ambiguous time (October): the first one (summer). Nonexistent time (March): the offset from before the change.
function localToUtcMs(y, mo, d, h, mi, s) {
  const local = Date.UTC(y, mo - 1, d, h, mi, s);
  const summer = local - 2 * HOUR_MS;
  if (madridOffsetHours(summer) === 2) return summer;
  return local - HOUR_MS;
}

// UTC instant in ms -> components in Barcelona time.
function utcToLocalParts(utcMs) {
  const dt = new Date(utcMs + madridOffsetHours(utcMs) * HOUR_MS);
  return {
    y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate(),
    h: dt.getUTCHours(), mi: dt.getUTCMinutes(), s: dt.getUTCSeconds(),
  };
}

// "2026-10-24T22:00:00.000" | "2026-10-24 22:00:00" | "2026-10-24" -> UTC ms (null if not valid).
// Without a zone = Barcelona time. If it has an explicit zone (Z, +02:00) it is respected.
function parseDate(value) {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value).trim();
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) && /\d{2}:\d{2}/.test(text)) {
    const abs = Date.parse(text);
    return Number.isNaN(abs) ? null : abs;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?$/.exec(text);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4] || 0, m[5] || 0, m[6] || 0].map(Number);
  const probe = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  // Date.UTC "rounds" impossible dates (31 February -> March): they are discarded
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d ||
      probe.getUTCHours() !== h || probe.getUTCMinutes() !== mi) return null;
  return localToUtcMs(y, mo, d, h, mi, s);
}

// Start time from `horari` ("A les 18 h", "21.30 h", "20 h Durada: 1 hora").
// Only accepted if the schedule STARTS with the time: "de 10 a 22 h" (opening hours) does not count.
function hourFromSchedule(text) {
  const m = /^\s*(?:a\s+partir\s+de\s+(?:les|la)\s+|a\s+les\s+|a\s+la\s+|a\s+l')?(\d{1,2})(?:[.:](\d{2}))?\s*h\b/i.exec(
    cleanText(text),
  );
  if (!m) return null;
  const hour = Number.parseInt(m[1], 10);
  return hour < 24 ? hour : null;
}

// ---------------------------------------------------------------- price, location, images, url
// Amount in Catalan format: "12,50" -> 12.5, "1.200" -> 1200, "1.200,50" -> 1200.5, "12.5" -> 12.5.
const AMOUNT = "(\\d{1,3}(?:\\.\\d{3})+(?:,\\d+)?|\\d+(?:[.,]\\d+)?)";
const PRICE_AFTER = new RegExp(AMOUNT + "\\s*(?:€|euros?\\b)");
const PRICE_BEFORE = new RegExp("€\\s*" + AMOUNT);

function parseAmount(text) {
  const thousands = /^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(text);
  const value = Number.parseFloat((thousands ? text.replace(/\./g, "") : text).replace(",", "."));
  return Math.round(value * 100) / 100; // cents
}

// 0 = free; null = unknown. `isFree` is the `gratuita` field ("Sí"/"No").
function parsePrice(value, isFree) {
  if (typeof isFree === "string" && stripAccents(isFree).trim().toLowerCase() === "si") return 0;
  if (value === null || value === undefined) return null;
  const text = cleanText(value).toLowerCase();
  if (!text) return null;
  if (text.indexOf("gratu") !== -1 || text.indexOf("entrada lliure") !== -1) return 0;
  // Only a number together with a currency is trusted: "938 123 456" or "a les 18 h" are NOT prices.
  const m = PRICE_AFTER.exec(text) || PRICE_BEFORE.exec(text);
  return m ? parseAmount(m[1]) : null;
}

// "41.3851" or "41,3851" -> number; null if it is not a whole number ("41.38abc", "", null).
function parseCoordinate(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().replace(/\s+/g, "");
  if (!/^[+-]?\d+(?:[.,]\d+)?$/.test(text)) return null;
  return Number.parseFloat(text.replace(",", "."));
}

const COORD_DECIMALS = 1e6; // 6 decimals ≈ 11 cm: the rest is source noise
const roundCoordinate = (value) => Math.round(value * COORD_DECIMALS) / COORD_DECIMALS;
const inWideCatalonia = (lat, lon) => lat >= 40.0 && lat <= 43.5 && lon >= 0.0 && lon <= 4.0;

// ---------------------------------------------------------------- inside or outside Catalonia
// The wide box above also contains Northern Catalonia (Ceret, Perpignan), Andorra, La Franja (Fraga,
// Mequinenza) and Menorca. To decide:
//   1. The province given by the source itself in `comarca`/`municipi` ("agenda:ubicacions/girona/..."):
//      a Catalan province is respected; "fora-de-catalunya" is discarded.
//   2. If the source gives none (≈ 2% of records), the point is checked against a simplified outline.
// The outline is approximate (± 1-2 km at the border) and only applies to case 2. Validated with 48,239 real
// records with a Catalan comarca: it leaves out 0.075%, almost all from Llívia, the enclave inside France.
const CATALAN_PROVINCES = ["barcelona", "girona", "lleida", "tarragona"];
const OUTSIDE_PROVINCE = "fora-de-catalunya";
// [longitude, latitude], clockwise from the Val d'Aran. The sea stretches are wide on purpose.
const CATALONIA_OUTLINE = [
  [0.64, 42.70], [0.66, 42.86], [0.86, 42.87], [1.00, 42.78], [1.10, 42.73], [1.40, 42.72],
  [1.441, 42.604], [1.42, 42.53], [1.45, 42.43], [1.62, 42.45], [1.726, 42.502], // Andorra is left out
  [1.84, 42.475], [1.935, 42.437], [2.02, 42.39], [2.12, 42.39], [2.30, 42.43], [2.48, 42.375],
  [2.57, 42.385], [2.65, 42.355], [2.75, 42.41], [2.86, 42.447], [3.00, 42.465], [3.17, 42.437],
  [3.45, 42.35], [3.45, 41.70], [2.40, 41.05], [1.40, 40.75], [0.75, 40.50], [0.52, 40.523],
  [0.40, 40.58], [0.26, 40.625], [0.22, 40.80], [0.25, 40.93], [0.28, 41.04], [0.27, 41.12],
  [0.34, 41.22], [0.40, 41.30], [0.37, 41.40], [0.33, 41.47], [0.44, 41.60], [0.40, 41.74],
  [0.52, 41.86], [0.58, 41.98], [0.70, 42.12], [0.72, 42.33], [0.69, 42.50], [0.64, 42.60],
];

// Point in polygon (ray casting).
function inCataloniaOutline(lat, lon) {
  let inside = false;
  for (let i = 0, j = CATALONIA_OUTLINE.length - 1; i < CATALONIA_OUTLINE.length; j = i++) {
    const [xi, yi] = CATALONIA_OUTLINE[i];
    const [xj, yj] = CATALONIA_OUTLINE[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Province from the path "agenda:ubicacions/<province>/..." of the comarca or municipality; "" if none.
function sourceProvince(item) {
  for (const value of [item.comarca, item.municipi]) {
    const m = /agenda:ubicacions\/([^/,\s]+)/.exec(String(value || ""));
    if (m) return m[1].toLowerCase();
  }
  return "";
}

function outsideCatalonia(item, lat, lon) {
  const province = sourceProvince(item);
  if (province === OUTSIDE_PROVINCE) return true;
  if (CATALAN_PROVINCES.indexOf(province) !== -1) return false;
  return !inCataloniaOutline(lat, lon);
}

// Lowercase email address. If there are several ("a@x.cat; b@y.cat"), the first valid one; if none
// is, empty.
function normalizeEmail(value) {
  for (const part of cleanText(value).split(/[\s,;\/]+/)) {
    const email = part.replace(/^mailto:/i, "").toLowerCase();
    if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(email)) return email;
  }
  return "";
}

function parsePlace(municipalityRaw, comarcaRaw) {
  const one = (raw, table) => {
    const text = cleanText(raw);
    if (!text) return "";
    if (text.indexOf("agenda:") === -1 && text.indexOf("/") === -1) return text; // plain text: it is kept (cleaned)
    const slug = lastSlug(text);
    return (table && table[slug]) || slugToLabel(slug);
  };
  return [one(municipalityRaw), one(comarcaRaw, COMARQUES)];
}

function parseImages(value) {
  const out = [];
  for (let img of splitList(value)) {
    if (img.startsWith("//")) img = "https:" + img;
    else if (img.startsWith("/")) img = IMAGE_BASE + img;
    // Old absolute URLs point to the host that does not serve
    img = img.replace("://cultura.gencat.cat/", "://agenda.cultura.gencat.cat/");
    if (img.startsWith("http")) out.push(img);
  }
  return out;
}

// Tags without repeats; "Teatre" and "teatre" count as the same (the first one is kept).
function tagsFrom(value) {
  const tags = [];
  const seen = new Set();
  for (const raw of splitList(value)) {
    const label = raw.indexOf("agenda:") !== -1 || raw.indexOf("/") !== -1 ? slugToLabel(lastSlug(raw)) : cleanText(raw);
    const key = label.toLowerCase();
    if (label && !seen.has(key)) {
      seen.add(key);
      tags.push(label);
    }
  }
  return tags;
}

// `url` can carry several comma-separated URLs; one is a search page of the Generalitat agenda,
// which is not useful as the event link. The first good one is taken.
function pickEventUrl(value) {
  const urls = splitList(value).filter((u) => u.startsWith("http"));
  const good = urls.filter((u) => u.indexOf("agenda.cultura.gencat.cat") === -1);
  return good.length ? good[0] : "";
}

// Decodes base64url (with or without padding) to UTF-8 text; throws if it is not valid UTF-8.
function base64UrlToUtf8(token) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const bytes = [];
  let bits = 0;
  let acc = 0;
  for (const ch of token) {
    const v = alphabet.indexOf(ch);
    if (v === -1) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
      acc &= (1 << bits) - 1;
    }
  }
  return decodeURIComponent(bytes.map((b) => "%" + (b < 16 ? "0" : "") + b.toString(16)).join(""));
}

// Reads ambits/categories from the `c=` parameter (base64 JSON) of the agenda search
// links. Best effort: if nothing fits it returns [].
function gencatTaxonomy(value) {
  const out = [];
  for (const url of splitList(value)) {
    const m = /[?&]c=([A-Za-z0-9_-]+)/.exec(url);
    if (!m) continue;
    let data;
    try {
      data = JSON.parse(base64UrlToUtf8(m[1].replace(/_+$/, ""))); // trailing '__' acts as '==' padding
    } catch (e) {
      continue;
    }
    if (!data || typeof data !== "object") continue;
    for (const key of ["ambits", "categories"]) {
      for (const item of data[key] || []) out.push(lastSlug(item).replace(/-/g, " "));
    }
  }
  return out;
}

// ---------------------------------------------------------------- categorization
function normText(text) {
  const t = stripAccents(text || "").toLowerCase()
    .replace(/·/g, "").replace(/-/g, " ").replace(/'/g, " ").replace(/’/g, " ");
  return " " + t + " ";
}

function compileWords(words) {
  const source = words
    .map((w) => (w.endsWith("$") ? "\\b" + escapeRegExp(w.slice(0, -1)) + "\\b" : "\\b" + escapeRegExp(w)))
    .join("|");
  return { test: new RegExp(source), all: new RegExp(source, "g") };
}

const RX = {};
for (const cat of Object.keys(KEYWORDS)) RX[cat] = compileWords(KEYWORDS[cat]);
const RX_TITLE = {};
for (const cat of Object.keys(TITLE_ONLY)) RX_TITLE[cat] = compileWords(TITLE_ONLY[cat]);

// Returns the matching categories (in EVENT_CATEGORIES order).
//   primary   : reliable text (title, tags, source taxonomy): 1 match is enough.
//   secondary : long text (description): DESC_MIN_HITS matches are needed.
//   startHourLocal: start time in local time (null if unknown). >= 21h -> "Nit".
function categorize(primary, secondary, startHourLocal) {
  const p = normText(primary);
  const d = normText(secondary);
  const found = new Set();
  for (const cat of Object.keys(RX)) {
    if (RX[cat].test.test(p) || (RX_TITLE[cat] && RX_TITLE[cat].test.test(p))) {
      found.add(cat);
    } else if ((d.match(RX[cat].all) || []).length >= DESC_MIN_HITS) {
      found.add(cat);
    }
  }
  for (const cat of Object.keys(RX_TITLE)) {
    if (!found.has(cat) && RX_TITLE[cat].test.test(p)) found.add(cat);
  }
  if (startHourLocal !== null && startHourLocal !== undefined && startHourLocal >= 21) found.add("Nit");
  return EVENT_CATEGORIES.filter((c) => found.has(c));
}

// ---------------------------------------------------------------- main normalization
const asUrl = (u) => (u && typeof u === "object" ? u.url : u); // a Socrata URL-type field arrives as {url: "..."}

// Raw Socrata item -> { doc } shaped like the Event model, or { skip: "reason" }.
function normalizeItem(item) {
  const code = item.codi ? String(item.codi).trim() : "";
  if (!code) return { skip: "sense_codi" };
  // It is the upsert key: no spaces, separators or odd text that would create duplicates.
  if (!VALID_CODE.test(code)) return { skip: "codi_invalid" };

  let lat = parseCoordinate(item.latitud);
  let lon = parseCoordinate(item.longitud);
  if (lat === null || lon === null) return { skip: "sense_coordenades" };
  if (!inWideCatalonia(lat, lon) && inWideCatalonia(lon, lat)) [lat, lon] = [lon, lat]; // latitude and longitude
                                                                                        // swapped
  if (!inWideCatalonia(lat, lon) || outsideCatalonia(item, lat, lon)) return { skip: "fora_de_catalunya" };

  const title = cleanText(item.denominaci || "Sense títol");
  if (!title) return { skip: "sense_titol" };

  const startMs = parseDate(item.data_inici);
  if (startMs === null) return { skip: "sense_data_inici" };
  const startYear = utcToLocalParts(startMs).y; // year in Barcelona: 2000-01-01 00:00 local is still 1999 in UTC
  if (startYear < MIN_START_YEAR || startYear > MAX_START_YEAR) return { skip: "data_inici_incoherent" }; // "0203", "9999"
  const endParsed = parseDate(item.data_fi);
  // End before the start: it is unknown which of the two is wrong, and the event cannot be shown properly.
  if (endParsed !== null && endParsed < startMs) return { skip: "data_fi_anterior_a_inici" };
  let endMs = endParsed === null ? startMs : endParsed;
  if (Math.floor((endMs - startMs) / 86400000) > MAX_EVENT_SPAN_DAYS) {
    endMs = startMs; // absurd end date (e.g. year 2924): it cannot be trusted
  }
  // The source gives dates without time (00:00). Otherwise, a single-day event would be considered
  // ended from midnight of that same day and the API (endDate >= now) would never show it.
  const endLocal = utcToLocalParts(endMs);
  if (endLocal.h === 0 && endLocal.mi === 0 && endLocal.s === 0) {
    endMs = localToUtcMs(endLocal.y, endLocal.mo, endLocal.d, 23, 59, 59);
  }

  const [municipality, comarca] = parsePlace(item.municipi, item.comarca);
  const urlRaw = [asUrl(item.url), asUrl(item.enlla_os)].filter(Boolean).join(",");
  const tags = tagsFrom(item.tags_categor_es);
  const startLocal = utcToLocalParts(startMs);
  // The actual time is usually in `horari` (free text); data_inici is almost always at 00:00.
  let hour = hourFromSchedule(item.horari);
  if (hour === null && (startLocal.h || startLocal.mi)) hour = startLocal.h;
  const ambitsText = splitList(item.tags_mbits).map((a) => lastSlug(a).replace(/-/g, " ")).join(" ");
  const description = cleanText(item.descripcio);

  const doc = {
    code,
    title,
    description,
    startDate: new Date(startMs),
    endDate: new Date(endMs),
    schedule: cleanText(item.horari),
    venue: cleanText(item.espai),
    address: cleanText(item.adre_a),
    municipality,
    comarca,
    categories: categorize(
      `${title} ${tags.join(" ")} ${ambitsText} ${gencatTaxonomy(urlRaw).join(" ")}`,
      description,
      hour,
    ),
    tags,
    url: pickEventUrl(urlRaw),
    images: parseImages(item.imatges),
    email: normalizeEmail(item.email),
    phone: cleanText(item.tel_fon),
    source: "ingest",
  };
  if (lat >= LAT_RANGE[0] && lat <= LAT_RANGE[1] && lon >= LNG_RANGE[0] && lon <= LNG_RANGE[1]) {
    doc.location = { type: "Point", coordinates: [roundCoordinate(lon), roundCoordinate(lat)] }; // GeoJSON: [longitude,
                                                                                                 // latitude]
  }
  const price = parsePrice(item.entrades, item.gratuita);
  if (price !== null) doc.price = price;
  return { doc };
}

// (filter, update) for an idempotent upsert by `code`. Imitates the Mongoose timestamps.
function buildOperation(doc, now) {
  const update = {
    $set: Object.assign({}, doc, { updatedAt: now }),
    $setOnInsert: { createdAt: now },
  };
  const unset = {};
  for (const f of OPTIONAL_FIELDS) if (!(f in doc)) unset[f] = "";
  if (Object.keys(unset).length > 0) update.$unset = unset;
  return { updateOne: { filter: { code: doc.code }, update, upsert: true } };
}

// ---------------------------------------------------------------- retries if the source is saturated
// If the Generalitat API responds saturated, the sync is not done and is rescheduled for later,
// always within the early-morning window. Atlas does not allow scheduling a one-off run from a function:
// the trigger runs every 30 minutes within the window and the state saved in `estatSincronitzacio` decides whether
// to download (first attempt of the day or pending retry) or not (already done, waiting, or until tomorrow).
const STATE_COLLECTION = "estatSincronitzacio";
const STATE_ID = "daily_agenda_sync";
const SATURATED_STATUSES = [429, 502, 503, 504];
const RETRY_BASE_MINUTES = 30; // wait before the 1st retry; it doubles on each attempt (30, 60, 120...)
const MAX_RETRY_AFTER_MINUTES = 180; // a longer Retry-After is not fully respected
// Last cron tick ("*/30 4-6 * * *" -> 06:30 UTC, 07:30 or 08:30 in Barcelona). If the cron changes, this must
// change too: a retry scheduled after the last tick would never be run.
const LAST_TICK_UTC = { hour: 6, minute: 30 };
// The cron may fire a few seconds before the computed time (04:30:00 vs 04:30:05): margin so as not to miss the window.
const RETRY_TOLERANCE_MS = 5 * 60000;
const MINUTE_MS = 60000;

function saturatedError(message, retryAfterMs) {
  const err = new Error(message);
  err.saturated = true;
  err.retryAfterMs = retryAfterMs;
  return err;
}

// Case-insensitive header. Atlas gives each header as a list of values.
function headerValue(headers, name) {
  if (!headers) return undefined;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) {
      const value = headers[key];
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return undefined;
}

// Retry-After in seconds ("120") or as an HTTP date. null if missing or invalid.
function parseRetryAfterMs(value, nowMs) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return Number.parseInt(text, 10) * 1000;
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : Math.max(0, at - nowMs);
}

const isoDay = (date) => date.toISOString().split("T")[0];

// Result to return without downloading anything, or null if this run must sync.
function skipReason(state, now) {
  if (!state || state.day !== isoDay(now)) return null; // first attempt of the day
  if (state.status === "success") return { status: "already_done" };
  if (state.status === "retry_scheduled") {
    const nextMs = new Date(state.nextRetryAt).getTime();
    if (Number.isNaN(nextMs) || now.getTime() >= nextMs - RETRY_TOLERANCE_MS) return null;
    return { status: "waiting", proper_intent: new Date(nextMs).toISOString() };
  }
  return { status: "skipped", motiu: state.status }; // "failed" or "gave_up": it is retried tomorrow
}

// When the retry must happen after `attempts` failed attempts, or null if no cron tick
// could do it. The last tick that does it is LAST_TICK_UTC's, with the same margin as skipReason.
function planRetry(attempts, now, retryAfterMs) {
  let delay = RETRY_BASE_MINUTES * MINUTE_MS * Math.pow(2, attempts - 1);
  if (retryAfterMs) delay = Math.max(delay, Math.min(retryAfterMs, MAX_RETRY_AFTER_MINUTES * MINUTE_MS));
  const next = new Date(now.getTime() + delay);
  const lastTick = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), LAST_TICK_UTC.hour, LAST_TICK_UTC.minute);
  return next.getTime() <= lastTick + RETRY_TOLERANCE_MS ? next : null;
}

// ---------------------------------------------------------------- in-run retries (#279)
// A request to Open Data that fails with a transient error (saturation or connection) is retried right
// away, with a wait that grows on each retry. There are at most 3 retries for the whole run (not per
// page): once the 3rd is used up, the ingestion is cancelled (nothing has been written) and goes to the rescheduling
// above. The waits are short because an Atlas function has a maximum run time: at most 3 × 15 s.
const REQUEST_RETRY_DELAYS_MS = [2000, 4000, 8000]; // wait before the 1st, 2nd and 3rd retry
const MAX_REQUEST_RETRIES = REQUEST_RETRY_DELAYS_MS.length;
// A longer Retry-After is not waited for within the run: it is cancelled and the rescheduling respects it.
const MAX_INLINE_RETRY_AFTER_MS = 15000;

// If the environment has no setTimeout, the retry happens without waiting: better than not retrying.
function wait(ms) {
  return typeof setTimeout === "function" ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

// ---------------------------------------------------------------- ingestion log (#280)
// Each error leaves an error line in the Atlas logs (console.error) with the type, where it happened and what is done
// next. Each run ends with a line "Resum de la ingesta: {...}". If the run got to call the API,
// the summary is also saved in `estatSincronitzacio`: `ultimaExecucio` and `historial` (the last HISTORY_SIZE), so
// there is a record even if the Atlas logs have already been deleted.
// Error types: connexio, saturacio, api (non-transient response), json, element, escriptura, estat.
const MAX_LOGGED_ERRORS = 20; // in the saved summary; the logs show all of them
const HISTORY_SIZE = 30;
const MAX_MESSAGE_LENGTH = 300;

function createRunLog(now, forced) {
  return {
    inici: now, forcada: forced, peticions: 0, reintents: 0,
    llegits: 0, processats: 0, inserits: 0, actualitzats: 0, descartats: {}, errors: [], totalErrors: 0,
  };
}

// One line per error. `on` says where it happened (page, item, batch...) and `accio`, what is done next.
function logError(runLog, tipus, message, on, accio) {
  const missatge = String(message).slice(0, MAX_MESSAGE_LENGTH);
  runLog.totalErrors += 1;
  if (runLog.errors.length < MAX_LOGGED_ERRORS) {
    runLog.errors.push(Object.assign({ tipus, missatge, accio: accio || null, at: new Date() }, on || {}));
  }
  const where = on ? ` ${JSON.stringify(on)}` : "";
  console.error(`Error de la ingesta [${tipus}]${where}: ${missatge}.${accio ? ` ${accio}` : ""}`);
}

// Summary of a run: what was done, how long it took and which errors there were.
function buildSummary(runLog, day, attempts, outcome) {
  const fi = new Date();
  const summary = {
    dia: day,
    intent: attempts,
    forcada: runLog.forcada,
    resultat: outcome.status,
    inici: runLog.inici,
    fi,
    durada_ms: fi.getTime() - runLog.inici.getTime(),
    peticions: runLog.peticions,
    reintents: runLog.reintents,
    llegits: runLog.llegits,
    processats: runLog.processats,
    inserits: runLog.inserits,
    actualitzats: runLog.actualitzats,
    descartats: runLog.descartats,
    errors: runLog.totalErrors,
    detall_errors: runLog.errors,
  };
  if (outcome.nextRetryAt) summary.proper_intent = outcome.nextRetryAt;
  if (outcome.motiu) summary.motiu = outcome.motiu;
  return summary;
}

function logSummary(summary) {
  console.log(`Resum de la ingesta: ${JSON.stringify(summary)}`);
}

// GET with retries. Retries are counted in `runLog.reintents`, shared by the whole run.
// Returns the 200 response or throws: transient error exhausted -> `saturated`; any other, as is.
async function fetchWithRetries(url, runLog, page) {
  const on = { pagina: page };
  for (;;) {
    let response = null;
    let failure;
    let tipus;
    runLog.peticions += 1;
    try {
      response = await context.http.get({ url });
    } catch (err) { // timeout or connection reset: the server cannot cope
      tipus = "connexio";
      failure = saturatedError(`No s'ha pogut connectar amb l'API: ${(err && err.message) || err}`, null);
    }
    if (response) {
      if (SATURATED_STATUSES.indexOf(response.statusCode) === -1) {
        if (response.statusCode !== 200) { // non-transient error (400, 404, 500...): it is not retried
          const err = new Error(`Error de l'API (${response.statusCode}): ${response.body.text()}`);
          logError(runLog, "api", err.message, Object.assign({ estat_http: response.statusCode }, on), "No es reintenta.");
          err.logged = true;
          throw err;
        }
        return response;
      }
      const retryAfter = parseRetryAfterMs(headerValue(response.headers, "Retry-After"), Date.now());
      tipus = "saturacio";
      failure = saturatedError(`L'API està saturada (${response.statusCode})`, retryAfter);
      on.estat_http = response.statusCode;
    }
    failure.logged = true;

    if (runLog.reintents >= MAX_REQUEST_RETRIES) {
      logError(runLog, tipus, failure.message, on, `Ingesta cancel·lada: ja s'han fet els ${MAX_REQUEST_RETRIES} reintents.`);
      throw failure;
    }
    if (failure.retryAfterMs !== null && failure.retryAfterMs > MAX_INLINE_RETRY_AFTER_MS) {
      logError(runLog, tipus, failure.message, on, `Retry-After de ${Math.round(failure.retryAfterMs / 1000)} s: no s'espera ara.`);
      throw failure;
    }
    const delay = Math.max(REQUEST_RETRY_DELAYS_MS[runLog.reintents], failure.retryAfterMs || 0);
    runLog.reintents += 1;
    logError(runLog, tipus, failure.message, on, `Reintent ${runLog.reintents}/${MAX_REQUEST_RETRIES} d'aquesta execució en ${delay / 1000} s.`);
    delete on.estat_http;
    await wait(delay);
  }
}

// ---------------------------------------------------------------- sync
// Downloads and saves the events. Throws an error with `saturated` if the source is still saturated
// after the retries. The counters and errors are left in `runLog`.
async function syncAgenda(eventsCol, now, runLog) {
  const today = isoDay(now);
  // Until the end of the limit day (without the time, that day's events were left out)
  const windowEnd = isoDay(new Date(now.getTime() + WINDOW_DAYS * 86400000)) + "T23:59:59";
  // Maximum reasonable end date (3 years) to discard typos like year 2924
  const maxEndDate = new Date(now.getTime());
  maxEndDate.setUTCFullYear(now.getUTCFullYear() + 3);
  const maxEnd = isoDay(maxEndDate);

  const whereFilter = `data_fi>='${today}' and data_fi<='${maxEnd}' and data_inici<='${windowEnd}'`;
  // Deterministic order (with tiebreak by code) so pagination neither repeats nor loses rows.
  const order = encodeURIComponent("data_inici ASC, codi ASC");

  // All pages are downloaded before writing: if one fails, nothing is saved (not even partially).
  const rawItems = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = `${SOURCE_URL}?$limit=${PAGE_SIZE}&$offset=${page * PAGE_SIZE}&$order=${order}&$where=${encodeURIComponent(whereFilter)}`;
    console.log(`Descarregant esdeveniments (pàgina ${page + 1}): ${url}`);

    const response = await fetchWithRetries(url, runLog, page + 1);
    let batch;
    try {
      batch = JSON.parse(response.body.text());
    } catch (err) {
      const error = new Error("Error llegint el JSON de l'API.");
      logError(runLog, "json", `${error.message} ${(err && err.message) || err}`, { pagina: page + 1 }, "No es reintenta.");
      error.logged = true;
      throw error;
    }
    for (const item of batch) rawItems.push(item);
    runLog.llegits = rawItems.length;
    if (batch.length < PAGE_SIZE) break;
  }

  const skipped = runLog.descartats;
  const bump = (reason) => { skipped[reason] = (skipped[reason] || 0) + 1; };
  const byCode = new Map();
  for (const item of rawItems) {
    let result;
    try {
      result = normalizeItem(item);
    } catch (err) { // one odd item must not bring down the whole sync
      logError(runLog, "element", `Element no processable: ${err}`, { codi: (item && item.codi) || null }, "Es descarta.");
      bump("error_inesperat");
      continue;
    }
    if (result.skip) { bump(result.skip); continue; }
    if (byCode.has(result.doc.code)) bump("codi_duplicat");
    byCode.set(result.doc.code, result.doc); // the last one wins
  }

  // Only if there were any: it shows in the run result in the Atlas logs.
  const retried = runLog.reintents > 0 ? { reintents: runLog.reintents } : {};
  const docs = Array.from(byCode.values());
  runLog.processats = docs.length;
  if (docs.length === 0) {
    return Object.assign({ status: "no_data", llegits: rawItems.length, saltats: skipped }, retried);
  }

  for (let i = 0; i < docs.length; i += BATCH_SIZE) {
    const operations = docs.slice(i, i + BATCH_SIZE).map((doc) => buildOperation(doc, now));
    let result;
    try {
      result = await eventsCol.bulkWrite(operations, { ordered: false });
    } catch (err) {
      const failed = err && err.writeErrors ? err.writeErrors.length : null;
      logError(runLog, "escriptura", (err && err.message) || err,
        { lot: i / BATCH_SIZE + 1, operacions: operations.length, fallides: failed }, "La ingesta s'atura.");
      err.logged = true;
      throw err;
    }
    runLog.inserits += (result && result.upsertedCount) || 0;
    runLog.actualitzats += (result && result.modifiedCount) || 0;
  }

  return Object.assign({
    status: "success",
    llegits: rawItems.length,
    esdeveniments_processats: docs.length,
    nous_inserits: runLog.inserits,
    actualitzats: runLog.actualitzats,
    saltats: skipped,
  }, retried);
}

// ---------------------------------------------------------------- trigger
// `{ force: true }` (manual run from Atlas) syncs even if today has already been done or given up.
exports = async function (options) {
  const forced = Boolean(options && options.force);
  let mongodb = context.services.get("Caliu");
  if (!mongodb) {
    mongodb = context.services.get("mongodb-atlas");
  }
  if (!mongodb) {
    const message = "No s'ha trobat el servei de base de dades. Revisa Linked Data Sources.";
    console.error(`Error de la ingesta [configuracio]: ${message}`);
    throw new Error(message);
  }

  const db = mongodb.db("Caliu");
  const eventsCol = db.collection("esdeveniments");
  const stateCol = db.collection(STATE_COLLECTION);

  const now = new Date();
  const day = isoDay(now);
  const runLog = createRunLog(now, forced);
  let state;
  try {
    state = await stateCol.findOne({ _id: STATE_ID });
  } catch (err) {
    // Without the state it is unknown whether today has already been done: the API is not called and nothing is saved
    // (the DB does not respond), but the error line and a `failed` summary are left in the logs, with zero requests.
    const lastError = String((err && err.message) || err).slice(0, 500);
    logError(runLog, "estat", `no s'ha pogut llegir l'estat de la sincronització: ${lastError}`, null,
      "La ingesta s'atura sense cridar l'API.");
    logSummary(buildSummary(runLog, day, null, { status: "failed", motiu: lastError }));
    throw err;
  }
  if (!forced) {
    const skip = skipReason(state, now);
    if (skip) {
      // No API call: only the summary is left in the logs (it is not saved, since there is nothing to debug).
      logSummary(buildSummary(runLog, day, null, { status: skip.status, motiu: skip.motiu || null }));
      return skip;
    }
  }

  const attempts = (state && state.day === day ? state.attempts || 0 : 0) + 1;
  // Saves the day's state and the run summary; if it cannot be saved, it stays in the logs and throws.
  const finish = async (fields, outcome) => {
    const summary = buildSummary(runLog, day, attempts, outcome);
    logSummary(summary);
    try {
      await stateCol.updateOne(
        { _id: STATE_ID },
        {
          $set: Object.assign({ day, attempts, lastAttemptAt: now, nextRetryAt: null, lastError: null }, fields, {
            ultimaExecucio: summary,
          }),
          $push: { historial: { $each: [summary], $slice: -HISTORY_SIZE } },
        },
        { upsert: true },
      );
    } catch (err) {
      console.error(`Error de la ingesta [estat]: no s'ha pogut desar l'estat de l'execució: ${(err && err.message) || err}`);
      throw err;
    }
  };

  let result;
  try {
    result = await syncAgenda(eventsCol, now, runLog);
  } catch (err) {
    const lastError = String((err && err.message) || err).slice(0, 500);
    if (!err || !err.logged) logError(runLog, "inesperat", lastError, null, "La ingesta s'atura.");
    if (!err || !err.saturated) {
      await finish({ status: "failed", lastError }, { status: "failed", motiu: lastError }); // non-transient error: it is retried
                                                                                             // tomorrow
      throw err;
    }
    const nextRetryAt = planRetry(attempts, now, err.retryAfterMs);
    if (!nextRetryAt) {
      await finish({ status: "gave_up", lastError }, { status: "gave_up", motiu: lastError });
      throw new Error(`L'API continua saturada després de ${attempts} intents; es tornarà a provar demà. ${lastError}`);
    }
    await finish({ status: "retry_scheduled", lastError, nextRetryAt }, { status: "retry_scheduled", motiu: lastError, nextRetryAt });
    return { status: "retry_scheduled", intents: attempts, proper_intent: nextRetryAt.toISOString(), motiu: lastError };
  }

  await finish({ status: "success" }, { status: result.status });
  return Object.assign({ intents: attempts }, result);
};
