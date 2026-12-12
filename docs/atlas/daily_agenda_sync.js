// Atlas App Services -> Triggers -> daily_agenda_sync (Scheduled, cron "*/30 4-6 * * *" = cada 30 min de 04:00 a 06:30 UTC)
// Copia versionada. Si es toca el trigger a Atlas, actualitzeu també aquest fitxer.
//
// HORES VALL: la descàrrega es fa de matinada per no sobrecarregar els servidors de la Generalitat. El primer
// intent és a les 04:00 UTC. Si l'API respon saturada, es reprograma més tard dins la mateixa franja (vegeu
// "reintents" més avall); les altres execucions del cron no fan res si avui ja s'ha sincronitzat.
// Dins de cada execució, una petició que falla per saturació o connexió es torna a provar al moment amb una
// espera creixent (2, 4 i 8 s), amb un màxim de 3 reintents per execució; si no n'hi ha prou, la ingesta es
// cancel·la sense escriure res i es reprograma (vegeu "reintents dins l'execució").
// REGISTRE: cada error deixa una línia d'error als logs i cada execució acaba amb un resum, que també es desa a
// `estatSincronitzacio` (`ultimaExecucio` i `historial`). Vegeu "registre de la ingesta".
//
// ÚNICA COL·LECCIÓ: aquest trigger escriu directament a `Caliu.esdeveniments` amb el MATEIX
// esquema que llegeix api-node (apps/api-node/src/models/Event.js): code, title, startDate,
// categories, price numèric, images amb URL completa, etc. Ja no hi ha cap pas intermedi: la
// ingesta Python (app/ingest) i la col·lecció `events` s'han eliminat.
//
// La normalització (neteja de text, dates a hora de Barcelona, preu, imatges, categories...) és
// el port a JavaScript de l'antic python-service/app/ingest/{normalize,categories}.py.
// tests/atlasSync.test.js la comprova contra casos "golden" generats amb aquell codi Python.
//
// IMPORTANT: EVENT_CATEGORIES ha de ser idèntic a apps/api-node/src/domain/eventCategories.js
// (el test ho comprova).
//
// DATES: la font (Socrata) dóna `data_inici` com "2026-10-24T22:00:00.000", és a dir hora LOCAL
// de Barcelona sense zona. Aquí es llegeix com a tal i es desa com a instant UTC correcte.
// El càlcul d'horari d'estiu/hivern és manual (UE: últim diumenge de març/octubre a la 01:00 UTC)
// perquè no cal dependre d'`Intl` ni de la zona horària del servidor.

// ---------------------------------------------------------------- configuració
const SOURCE_URL = "https://analisi.transparenciacatalunya.cat/resource/rhpv-yr4f.json";
const WINDOW_DAYS = 7; // CANVIAR si es vol veure més enllà d'una setmana
const PAGE_SIZE = 1000;
const MAX_PAGES = 20; // salvaguarda: 20.000 esdeveniments com a màxim
const BATCH_SIZE = 500;
// Camps que només tenen sentit si la font els té: si desapareixen, s'han d'esborrar.
const OPTIONAL_FIELDS = ["location", "price"];

const IMAGE_BASE = "https://agenda.cultura.gencat.cat"; // `cultura.gencat.cat` dona 404 per a aquests recursos
// Límits aproximats de Catalunya: coordenades fora d'aquí són gairebé segur errors de la font.
const LAT_RANGE = [40.4, 42.95];
const LNG_RANGE = [0.1, 3.4];
const MAX_EVENT_SPAN_DAYS = 3 * 366; // exposicions llargues sí; anys 2924 no
// Anys d'inici possibles: fora d'aquí són errades de la font ("0203-06-10", "9999-09-09") i es descarten.
const MIN_START_YEAR = 2000;
const MAX_START_YEAR = 2100;
// Codi oficial de l'agenda (p. ex. "20260430004"): és la clau de l'upsert.
const VALID_CODE = /^[A-Za-z0-9_-]{1,64}$/;
const DESC_MIN_HITS = 2; // coincidències necessàries a la descripció per assignar una categoria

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

// Paraules clau (sense accents, minúscules). Per defecte coincideixen com a PREFIX de paraula
// ("concert" -> concert, concerts, concertino). Si acaben en "$" han de ser la paraula exacta.
//   KEYWORDS    : compten al títol/etiquetes i a la descripció
//   TITLE_ONLY  : massa ambigües per a la descripció, només compten al títol/etiquetes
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
// Un "festival" o un "cicle" sense més pistes NO bastan per classificar: són massa genèrics.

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

// Entitats HTML habituals a les descripcions (subconjunt; les desconegudes es deixen tal qual).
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

// ---------------------------------------------------------------- helpers de text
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

// Caràcters que no es veuen però trenquen cerques i comparacions: amplada zero, guionet tou, BOM i
// caràcters de control (menys el salt de línia).
const INVISIBLE_CHARS = /[\u200b-\u200d\u2060\ufeff\u00ad\u0000-\u0008\u000b\u000e-\u001f\u007f]/g;
// Espais no separables i altres espais Unicode: es tracten com un espai normal.
const UNICODE_SPACES = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g;

// Treu HTML, desfà entitats (&amp;...), unifica la codificació Unicode (NFC), elimina caràcters
// invisibles i normalitza espais i salts de línia.
function cleanText(value) {
  if (value === null || value === undefined) return "";
  let text = String(value).replace(/<br\s*\/?>|<\/p>/gi, "\n");
  text = text.replace(/<[^>]+>/g, "");
  text = unescapeHtml(text).normalize("NFC");
  text = text.replace(/\r\n?/g, "\n").replace(INVISIBLE_CHARS, "").replace(UNICODE_SPACES, " ");
  text = text.replace(/[ \t\f\v]+/g, " ");
  text = text.replace(/ *\n */g, "\n"); // sense espais a l'inici o al final de cada línia
  text = text.replace(/\n{2,}/g, "\n\n");
  return text.trim();
}

function capitalize(w) {
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}

// 'vilafranca-del-penedes' -> 'Vilafranca del Penedes' (els accents NO es poden recuperar).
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

// ---------------------------------------------------------------- dates (hora de Barcelona)
const HOUR_MS = 3600000;

function lastSundayOfMonth(year, monthIndex) {
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0));
  return lastDay.getUTCDate() - lastDay.getUTCDay();
}

// Desfasament de Europe/Madrid respecte d'UTC (en hores) a l'instant `utcMs`: 2 a l'estiu, 1 a l'hivern.
function madridOffsetHours(utcMs) {
  const year = new Date(utcMs).getUTCFullYear();
  const dstStart = Date.UTC(year, 2, lastSundayOfMonth(year, 2), 1); // últim diumenge de març, 01:00 UTC
  const dstEnd = Date.UTC(year, 9, lastSundayOfMonth(year, 9), 1); // últim diumenge d'octubre, 01:00 UTC
  return utcMs >= dstStart && utcMs < dstEnd ? 2 : 1;
}

// Hora local de Barcelona (components) -> instant UTC en ms.
// Hora ambigua (octubre): la primera (estiu). Hora inexistent (març): l'offset d'abans del canvi.
function localToUtcMs(y, mo, d, h, mi, s) {
  const local = Date.UTC(y, mo - 1, d, h, mi, s);
  const summer = local - 2 * HOUR_MS;
  if (madridOffsetHours(summer) === 2) return summer;
  return local - HOUR_MS;
}

// Instant UTC en ms -> components en hora de Barcelona.
function utcToLocalParts(utcMs) {
  const dt = new Date(utcMs + madridOffsetHours(utcMs) * HOUR_MS);
  return {
    y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate(),
    h: dt.getUTCHours(), mi: dt.getUTCMinutes(), s: dt.getUTCSeconds(),
  };
}

// "2026-10-24T22:00:00.000" | "2026-10-24 22:00:00" | "2026-10-24" -> ms UTC (null si no és vàlida).
// Sense zona = hora de Barcelona. Si porta zona explícita (Z, +02:00) es respecta.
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
  // Date.UTC "arrodoneix" dates impossibles (31 de febrer -> març): es descarten
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d ||
      probe.getUTCHours() !== h || probe.getUTCMinutes() !== mi) return null;
  return localToUtcMs(y, mo, d, h, mi, s);
}

// Hora d'inici a partir de `horari` ("A les 18 h", "21.30 h", "20 h Durada: 1 hora").
// Només s'accepta si l'horari COMENÇA amb l'hora: "de 10 a 22 h" (horari d'obertura) no val.
function hourFromSchedule(text) {
  const m = /^\s*(?:a\s+partir\s+de\s+(?:les|la)\s+|a\s+les\s+|a\s+la\s+|a\s+l')?(\d{1,2})(?:[.:](\d{2}))?\s*h\b/i.exec(
    cleanText(text),
  );
  if (!m) return null;
  const hour = Number.parseInt(m[1], 10);
  return hour < 24 ? hour : null;
}

// ---------------------------------------------------------------- preu, ubicació, imatges, url
// Import en format català: "12,50" -> 12.5, "1.200" -> 1200, "1.200,50" -> 1200.5, "12.5" -> 12.5.
const AMOUNT = "(\\d{1,3}(?:\\.\\d{3})+(?:,\\d+)?|\\d+(?:[.,]\\d+)?)";
const PRICE_AFTER = new RegExp(AMOUNT + "\\s*(?:€|euros?\\b)");
const PRICE_BEFORE = new RegExp("€\\s*" + AMOUNT);

function parseAmount(text) {
  const thousands = /^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(text);
  const value = Number.parseFloat((thousands ? text.replace(/\./g, "") : text).replace(",", "."));
  return Math.round(value * 100) / 100; // cèntims
}

// 0 = gratuït; null = desconegut. `isFree` és el camp `gratuita` ("Sí"/"No").
function parsePrice(value, isFree) {
  if (typeof isFree === "string" && stripAccents(isFree).trim().toLowerCase() === "si") return 0;
  if (value === null || value === undefined) return null;
  const text = cleanText(value).toLowerCase();
  if (!text) return null;
  if (text.indexOf("gratu") !== -1 || text.indexOf("entrada lliure") !== -1) return 0;
  // Només es fia d'un número acompanyat de moneda: "938 123 456" o "a les 18 h" NO són preus.
  const m = PRICE_AFTER.exec(text) || PRICE_BEFORE.exec(text);
  return m ? parseAmount(m[1]) : null;
}

// "41.3851" o "41,3851" -> número; null si no és un número sencer ("41.38abc", "", null).
function parseCoordinate(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().replace(/\s+/g, "");
  if (!/^[+-]?\d+(?:[.,]\d+)?$/.test(text)) return null;
  return Number.parseFloat(text.replace(",", "."));
}

const COORD_DECIMALS = 1e6; // 6 decimals ≈ 11 cm: la resta és soroll de la font
const roundCoordinate = (value) => Math.round(value * COORD_DECIMALS) / COORD_DECIMALS;
const inWideCatalonia = (lat, lon) => lat >= 40.0 && lat <= 43.5 && lon >= 0.0 && lon <= 4.0;

// ---------------------------------------------------------------- dins o fora de Catalunya
// La caixa ampla de dalt també conté la Catalunya Nord (Ceret, Perpinyà), Andorra, la Franja (Fraga,
// Mequinensa) i Menorca. Per decidir-ho:
//   1. La província que dona la mateixa font a `comarca`/`municipi` ("agenda:ubicacions/girona/..."):
//      una província catalana es respecta; "fora-de-catalunya" es descarta.
//   2. Si la font no en dona cap (≈ 2 % dels registres), es comprova el punt amb un contorn simplificat.
// El contorn és aproximat (± 1-2 km a la frontera) i només s'aplica al cas 2. Validat amb 48.239 registres
// reals amb comarca catalana: en deixa fora el 0,075 %, gairebé tots de Llívia, l'enclavament dins de França.
const CATALAN_PROVINCES = ["barcelona", "girona", "lleida", "tarragona"];
const OUTSIDE_PROVINCE = "fora-de-catalunya";
// [longitud, latitud], en sentit horari des de la Val d'Aran. Els trams de mar són amples a propòsit.
const CATALONIA_OUTLINE = [
  [0.64, 42.70], [0.66, 42.86], [0.86, 42.87], [1.00, 42.78], [1.10, 42.73], [1.40, 42.72],
  [1.441, 42.604], [1.42, 42.53], [1.45, 42.43], [1.62, 42.45], [1.726, 42.502], // Andorra queda fora
  [1.84, 42.475], [1.935, 42.437], [2.02, 42.39], [2.12, 42.39], [2.30, 42.43], [2.48, 42.375],
  [2.57, 42.385], [2.65, 42.355], [2.75, 42.41], [2.86, 42.447], [3.00, 42.465], [3.17, 42.437],
  [3.45, 42.35], [3.45, 41.70], [2.40, 41.05], [1.40, 40.75], [0.75, 40.50], [0.52, 40.523],
  [0.40, 40.58], [0.26, 40.625], [0.22, 40.80], [0.25, 40.93], [0.28, 41.04], [0.27, 41.12],
  [0.34, 41.22], [0.40, 41.30], [0.37, 41.40], [0.33, 41.47], [0.44, 41.60], [0.40, 41.74],
  [0.52, 41.86], [0.58, 41.98], [0.70, 42.12], [0.72, 42.33], [0.69, 42.50], [0.64, 42.60],
];

// Punt dins del polígon (ray casting).
function inCataloniaOutline(lat, lon) {
  let inside = false;
  for (let i = 0, j = CATALONIA_OUTLINE.length - 1; i < CATALONIA_OUTLINE.length; j = i++) {
    const [xi, yi] = CATALONIA_OUTLINE[i];
    const [xj, yj] = CATALONIA_OUTLINE[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Província del camí "agenda:ubicacions/<província>/..." de la comarca o el municipi; "" si no n'hi ha.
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

// Adreça de correu en minúscules. Si n'hi ha diverses ("a@x.cat; b@y.cat"), la primera vàlida; si cap
// no ho és, buit.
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
    if (text.indexOf("agenda:") === -1 && text.indexOf("/") === -1) return text; // text pla: es respecta (net)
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
    // URLs absolutes antigues apunten al host que no serveix
    img = img.replace("://cultura.gencat.cat/", "://agenda.cultura.gencat.cat/");
    if (img.startsWith("http")) out.push(img);
  }
  return out;
}

// Etiquetes sense repetir; "Teatre" i "teatre" compten com la mateixa (es queda la primera).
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

// `url` pot dur diverses URLs separades per comes; una és un cercador de l'agenda de la Generalitat,
// que no serveix com a enllaç de l'esdeveniment. Es pren la primera bona.
function pickEventUrl(value) {
  const urls = splitList(value).filter((u) => u.startsWith("http"));
  const good = urls.filter((u) => u.indexOf("agenda.cultura.gencat.cat") === -1);
  return good.length ? good[0] : "";
}

// Decodifica base64url (amb o sense padding) a text UTF-8; llança si no és UTF-8 vàlid.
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

// Llegeix ambits/categories del paràmetre `c=` (JSON en base64) dels enllaços del cercador de
// l'agenda. Millor esforç: si res no quadra retorna [].
function gencatTaxonomy(value) {
  const out = [];
  for (const url of splitList(value)) {
    const m = /[?&]c=([A-Za-z0-9_-]+)/.exec(url);
    if (!m) continue;
    let data;
    try {
      data = JSON.parse(base64UrlToUtf8(m[1].replace(/_+$/, ""))); // '__' final fa de padding '=='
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

// ---------------------------------------------------------------- categorització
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

// Retorna les categories (en l'ordre d'EVENT_CATEGORIES) que encaixen.
//   primary   : text fiable (títol, etiquetes, taxonomia de la font): 1 coincidència n'hi ha prou.
//   secondary : text llarg (descripció): calen DESC_MIN_HITS coincidències.
//   startHourLocal: hora d'inici en hora local (null si es desconeix). >= 21h -> "Nit".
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

// ---------------------------------------------------------------- normalització principal
const asUrl = (u) => (u && typeof u === "object" ? u.url : u); // un camp de tipus URL de Socrata arriba com {url: "..."}

// Element cru de Socrata -> { doc } amb la forma del model Event, o { skip: "motiu" }.
function normalizeItem(item) {
  const code = item.codi ? String(item.codi).trim() : "";
  if (!code) return { skip: "sense_codi" };
  // És la clau de l'upsert: res d'espais, separadors ni textos estranys que generin duplicats.
  if (!VALID_CODE.test(code)) return { skip: "codi_invalid" };

  let lat = parseCoordinate(item.latitud);
  let lon = parseCoordinate(item.longitud);
  if (lat === null || lon === null) return { skip: "sense_coordenades" };
  if (!inWideCatalonia(lat, lon) && inWideCatalonia(lon, lat)) [lat, lon] = [lon, lat]; // latitud i longitud invertides
  if (!inWideCatalonia(lat, lon) || outsideCatalonia(item, lat, lon)) return { skip: "fora_de_catalunya" };

  const title = cleanText(item.denominaci || "Sense títol");
  if (!title) return { skip: "sense_titol" };

  const startMs = parseDate(item.data_inici);
  if (startMs === null) return { skip: "sense_data_inici" };
  const startYear = utcToLocalParts(startMs).y; // any a Barcelona: 2000-01-01 00:00 local encara és 1999 en UTC
  if (startYear < MIN_START_YEAR || startYear > MAX_START_YEAR) return { skip: "data_inici_incoherent" }; // "0203", "9999"
  const endParsed = parseDate(item.data_fi);
  // Fi abans de l'inici: no se sap quina de les dues és l'errada, i l'esdeveniment no es pot mostrar bé.
  if (endParsed !== null && endParsed < startMs) return { skip: "data_fi_anterior_a_inici" };
  let endMs = endParsed === null ? startMs : endParsed;
  if (Math.floor((endMs - startMs) / 86400000) > MAX_EVENT_SPAN_DAYS) {
    endMs = startMs; // data de fi absurda (p. ex. any 2924): no es pot confiar-hi
  }
  // La font dóna dates sense hora (00:00). Si no, un esdeveniment d'un sol dia es consideraria
  // acabat des de la mitjanit del mateix dia i la API (endDate >= ara) mai el mostraria.
  const endLocal = utcToLocalParts(endMs);
  if (endLocal.h === 0 && endLocal.mi === 0 && endLocal.s === 0) {
    endMs = localToUtcMs(endLocal.y, endLocal.mo, endLocal.d, 23, 59, 59);
  }

  const [municipality, comarca] = parsePlace(item.municipi, item.comarca);
  const urlRaw = [asUrl(item.url), asUrl(item.enlla_os)].filter(Boolean).join(",");
  const tags = tagsFrom(item.tags_categor_es);
  const startLocal = utcToLocalParts(startMs);
  // L'hora real sol anar a `horari` (text lliure); data_inici gairebé sempre és a les 00:00.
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
    doc.location = { type: "Point", coordinates: [roundCoordinate(lon), roundCoordinate(lat)] }; // GeoJSON: [longitud, latitud]
  }
  const price = parsePrice(item.entrades, item.gratuita);
  if (price !== null) doc.price = price;
  return { doc };
}

// (filtre, update) per a un upsert idempotent per `code`. Imita els timestamps de Mongoose.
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

// ---------------------------------------------------------------- reintents si la font està saturada
// Si l'API de la Generalitat respon saturada, la sincronització no es fa i es reprograma per més tard,
// sempre dins de la franja de matinada. Atlas no permet programar una execució puntual des d'una funció:
// el trigger s'executa cada 30 minuts dins la franja i l'estat desat a `estatSincronitzacio` decideix si
// toca descarregar (primer intent del dia o reintent pendent) o no (ja fet, esperant, o fins demà).
const STATE_COLLECTION = "estatSincronitzacio";
const STATE_ID = "daily_agenda_sync";
const SATURATED_STATUSES = [429, 502, 503, 504];
const RETRY_BASE_MINUTES = 30; // espera abans del 1r reintent; es dobla a cada intent (30, 60, 120...)
const MAX_RETRY_AFTER_MINUTES = 180; // un Retry-After més llarg no es respecta sencer
// Últim tick del cron ("*/30 4-6 * * *" -> 06:30 UTC, 07:30 o 08:30 a Barcelona). Si es canvia el cron, cal
// canviar-ho aquí: un reintent programat després de l'últim tick no l'executaria ningú.
const LAST_TICK_UTC = { hour: 6, minute: 30 };
// El cron pot disparar uns segons abans de l'hora calculada (04:30:00 vs 04:30:05): marge per no perdre la franja.
const RETRY_TOLERANCE_MS = 5 * 60000;
const MINUTE_MS = 60000;

function saturatedError(message, retryAfterMs) {
  const err = new Error(message);
  err.saturated = true;
  err.retryAfterMs = retryAfterMs;
  return err;
}

// Capçalera sense distingir majúscules. Atlas dona cada capçalera com a llista de valors.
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

// Retry-After en segons ("120") o com a data HTTP. null si no hi és o no és vàlid.
function parseRetryAfterMs(value, nowMs) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return Number.parseInt(text, 10) * 1000;
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : Math.max(0, at - nowMs);
}

const isoDay = (date) => date.toISOString().split("T")[0];

// Resultat a retornar sense descarregar res, o null si aquesta execució ha de sincronitzar.
function skipReason(state, now) {
  if (!state || state.day !== isoDay(now)) return null; // primer intent del dia
  if (state.status === "success") return { status: "already_done" };
  if (state.status === "retry_scheduled") {
    const nextMs = new Date(state.nextRetryAt).getTime();
    if (Number.isNaN(nextMs) || now.getTime() >= nextMs - RETRY_TOLERANCE_MS) return null;
    return { status: "waiting", proper_intent: new Date(nextMs).toISOString() };
  }
  return { status: "skipped", motiu: state.status }; // "failed" o "gave_up": es torna a provar demà
}

// Quan s'ha de fer el reintent després de `attempts` intents fallits, o null si cap tick del cron no el
// podria fer. L'últim tick que el fa és el de LAST_TICK_UTC, amb el mateix marge que skipReason.
function planRetry(attempts, now, retryAfterMs) {
  let delay = RETRY_BASE_MINUTES * MINUTE_MS * Math.pow(2, attempts - 1);
  if (retryAfterMs) delay = Math.max(delay, Math.min(retryAfterMs, MAX_RETRY_AFTER_MINUTES * MINUTE_MS));
  const next = new Date(now.getTime() + delay);
  const lastTick = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), LAST_TICK_UTC.hour, LAST_TICK_UTC.minute);
  return next.getTime() <= lastTick + RETRY_TOLERANCE_MS ? next : null;
}

// ---------------------------------------------------------------- reintents dins l'execució (#279)
// Una petició a Dades Obertes que falla per un error temporal (saturació o connexió) es torna a provar al
// moment, amb una espera que creix a cada reintent. Són 3 reintents com a màxim per a tota l'execució (no per
// pàgina): amb el 3r esgotat, la ingesta es cancel·la (no s'ha escrit res) i passa a la reprogramació de més amunt.
// Les esperes són curtes perquè una funció d'Atlas té un temps màxim d'execució: com a molt 3 × 15 s.
const REQUEST_RETRY_DELAYS_MS = [2000, 4000, 8000]; // espera abans del 1r, 2n i 3r reintent
const MAX_REQUEST_RETRIES = REQUEST_RETRY_DELAYS_MS.length;
// Un Retry-After més llarg no s'espera dins l'execució: es cancel·la i el respecta la reprogramació.
const MAX_INLINE_RETRY_AFTER_MS = 15000;

// Si l'entorn no té setTimeout, el reintent es fa sense esperar: millor que no reintentar.
function wait(ms) {
  return typeof setTimeout === "function" ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

// ---------------------------------------------------------------- registre de la ingesta (#280)
// Cada error deixa una línia d'error als logs d'Atlas (console.error) amb el tipus, on ha passat i què es fa
// després. Cada execució acaba amb una línia "Resum de la ingesta: {...}". Si l'execució ha arribat a cridar l'API,
// el resum també es desa a `estatSincronitzacio`: `ultimaExecucio` i `historial` (les HISTORY_SIZE últimes), perquè
// quedi constància encara que els logs d'Atlas ja s'hagin esborrat.
// Tipus d'error: connexio, saturacio, api (resposta no temporal), json, element, escriptura, estat.
const MAX_LOGGED_ERRORS = 20; // al resum desat; als logs hi surten tots
const HISTORY_SIZE = 30;
const MAX_MESSAGE_LENGTH = 300;

function createRunLog(now, forced) {
  return {
    inici: now, forcada: forced, peticions: 0, reintents: 0,
    llegits: 0, processats: 0, inserits: 0, actualitzats: 0, descartats: {}, errors: [], totalErrors: 0,
  };
}

// Una línia per error. `on` diu on ha passat (pàgina, element, lot...) i `accio`, què es fa a continuació.
function logError(runLog, tipus, message, on, accio) {
  const missatge = String(message).slice(0, MAX_MESSAGE_LENGTH);
  runLog.totalErrors += 1;
  if (runLog.errors.length < MAX_LOGGED_ERRORS) {
    runLog.errors.push(Object.assign({ tipus, missatge, accio: accio || null, at: new Date() }, on || {}));
  }
  const where = on ? ` ${JSON.stringify(on)}` : "";
  console.error(`Error de la ingesta [${tipus}]${where}: ${missatge}.${accio ? ` ${accio}` : ""}`);
}

// Resum d'una execució: què s'ha fet, quant ha trigat i quins errors hi ha hagut.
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

// GET amb reintents. Els reintents es compten a `runLog.reintents`, compartit per tota l'execució.
// Retorna la resposta 200 o llança: error temporal esgotat -> `saturated`; qualsevol altre, tal qual.
async function fetchWithRetries(url, runLog, page) {
  const on = { pagina: page };
  for (;;) {
    let response = null;
    let failure;
    let tipus;
    runLog.peticions += 1;
    try {
      response = await context.http.get({ url });
    } catch (err) { // temps esgotat o connexió tallada: el servidor no dona l'abast
      tipus = "connexio";
      failure = saturatedError(`No s'ha pogut connectar amb l'API: ${(err && err.message) || err}`, null);
    }
    if (response) {
      if (SATURATED_STATUSES.indexOf(response.statusCode) === -1) {
        if (response.statusCode !== 200) { // error no temporal (400, 404, 500...): no es reintenta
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

// ---------------------------------------------------------------- sincronització
// Descarrega i desa els esdeveniments. Llança un error amb `saturated` si la font continua saturada
// després dels reintents. Els comptadors i els errors queden a `runLog`.
async function syncAgenda(eventsCol, now, runLog) {
  const today = isoDay(now);
  // Fins al final del dia límit (sense l'hora, els esdeveniments d'aquell dia quedaven fora)
  const windowEnd = isoDay(new Date(now.getTime() + WINDOW_DAYS * 86400000)) + "T23:59:59";
  // Data de fi màxima raonable (3 anys) per descartar errates com l'any 2924
  const maxEndDate = new Date(now.getTime());
  maxEndDate.setUTCFullYear(now.getUTCFullYear() + 3);
  const maxEnd = isoDay(maxEndDate);

  const whereFilter = `data_fi>='${today}' and data_fi<='${maxEnd}' and data_inici<='${windowEnd}'`;
  // Ordre determinista (amb desempat per codi) perquè la paginació no repeteixi ni perdi files.
  const order = encodeURIComponent("data_inici ASC, codi ASC");

  // Totes les pàgines es descarreguen abans d'escriure: si una falla, no es desa res (ni parcialment).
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
    } catch (err) { // un element estrany no ha de tombar tota la sincronització
      logError(runLog, "element", `Element no processable: ${err}`, { codi: (item && item.codi) || null }, "Es descarta.");
      bump("error_inesperat");
      continue;
    }
    if (result.skip) { bump(result.skip); continue; }
    if (byCode.has(result.doc.code)) bump("codi_duplicat");
    byCode.set(result.doc.code, result.doc); // l'últim guanya
  }

  // Només si n'hi ha hagut: es veu al resultat de l'execució als logs d'Atlas.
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
// `{ force: true }` (execució manual des d'Atlas) sincronitza encara que avui ja s'hagi fet o s'hagi desistit.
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
    // Sense l'estat no se sap si avui ja s'ha fet: no es crida l'API ni es desa res (la BD no respon), però
    // queda la línia d'error i un resum `failed` als logs, amb zero peticions.
    const lastError = String((err && err.message) || err).slice(0, 500);
    logError(runLog, "estat", `no s'ha pogut llegir l'estat de la sincronització: ${lastError}`, null,
      "La ingesta s'atura sense cridar l'API.");
    logSummary(buildSummary(runLog, day, null, { status: "failed", motiu: lastError }));
    throw err;
  }
  if (!forced) {
    const skip = skipReason(state, now);
    if (skip) {
      // Cap crida a l'API: només es deixa el resum als logs (no es desa, perquè no hi ha res a depurar).
      logSummary(buildSummary(runLog, day, null, { status: skip.status, motiu: skip.motiu || null }));
      return skip;
    }
  }

  const attempts = (state && state.day === day ? state.attempts || 0 : 0) + 1;
  // Desa l'estat del dia i el resum de l'execució; si no es pot desar, queda als logs i es llança.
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
      await finish({ status: "failed", lastError }, { status: "failed", motiu: lastError }); // error no temporal: es torna a provar demà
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
