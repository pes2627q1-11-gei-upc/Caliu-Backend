# Traduccions dels esdeveniments

`api-node` ofereix una comanda finita per traduir documents de `esdeveniments`.
El job diari i el backfill fan servir `translatePendingEvents`, amb el traductor
injectable de `integrations/eventTranslator.js`. No cal cap dependència nova.

## Textos i persistència

Es tradueixen `title`, `description` i `schedule`. `schedule` és text lliure:
el model és String i el sync fa `cleanText(item.horari)`; les dates estructurades
es guarden separadament a `startDate` i `endDate`. Es preserven hores i dates
que apareguin dins del text. No es tradueixen adreces, noms de lloc ni taxonomies.

Els camps actuals sempre conserven els originals. El job detecta `sourceLanguage`
(`ca`, `es` o `en`) i desa només els altres dos idiomes, amb aquesta estructura:

```json
{
  "sourceLanguage": "ca",
  "sourceHash": "SHA-256 del JSON [title, description, schedule]",
  "translations": {
    "es": { "title": { "text": "Concierto", "sourceHash": "SHA-256 del títol original" } },
    "en": { "title": { "text": "Concert", "sourceHash": "SHA-256 del títol original" } }
  }
}
```

Cada idioma destí conté també `description` i `schedule`, inclosos els buits.
Els hashes utilitzen UTF-8 i els originals exactes; un camp absent equival a `""`.
Un canvi en qualsevol dels tres textos invalida el hash conjunt i es tradueix
la nova versió completa en una sola petició. Un canvi només de dates, ubicació
o timestamps no genera cap crida. No es necessita migració: l'absència de camps
de traducció ja identifica un document pendent. Els camps són opcionals al model.

Un lease temporal per document evita crides duplicades si se solapen execucions.
Abans de desar es comparen novament els tres originals i el token del lease.
Una resposta antiga es descarta si el sync ha canviat el text mentrestant.
Errors de traducció deixen un codi segur, el recompte `attempts`, l'instant
`lastAttemptAt` i `nextAttemptAt`. El primer error espera una hora; el segon,
un dia; el tercer i els següents, una setmana. El recompte correspon a una
versió dels originals (`translationJob.sourceHash`): un canvi del text el
reinicia i permet tornar-ho a provar sense esperar la pausa de la versió antiga.
Quan la traducció té èxit, s'esborren les metadades dels reintents.

El cursor prioritza els documents sense `lastAttemptAt` (mai intentats) i,
després, l'intent més antic, amb `_id` com a desempat. Així, deu errors permanents
no poden consumir indefinidament el pressupost davant de cinc documents nous.
Els documents antics que encara no tenen aquestes metadades continuen funcionant
sense migració. Un intent interromput conserva el recompte i es pot recuperar
quan caduca el lease.
No s'esborra ni es reverteix l'esdeveniment importat. Un 429 atura la passada;
no hi ha reintents HTTP ocults. Les passades següents recuperen els pendents.
Els errors de MongoDB/configuració sí que fan acabar la comanda amb error.

## Model, configuració i consum

Afegiu al `.env` local (o a les variables del procés que executa la comanda):

```dotenv
EVENT_TRANSLATION_MODEL=gemini-3.1-flash-lite
EVENT_TRANSLATION_MAX_OUTPUT_TOKENS=4096
```

La clau continua a `GEMINI_API_KEY`. `EVENT_TRANSLATION_MODEL` és independent
de `GEMINI_MODEL` (xatbot); no hi ha fallback automàtic a un model més car.
El límit de sortida és configurable entre 256 i 8192 tokens. Les crides tenen
`temperature: 0` i JSON com a sortida. Amb models que comencen per `gemini-3`
s'envia `thinkingConfig: { thinkingLevel: 'minimal' }`; per a la resta es manté
`thinkingConfig: { thinkingBudget: 0 }`. Només s'envien `title`, `description`
i `schedule` com a dades de l'esdeveniment.
`EVENT_TRANSLATION_TIMEOUT_MS` configura el timeout de cada crida (30000 ms
per defecte); el workflow el fixa a 60000 ms.
No s'envien identificadors, metadades, traduccions anteriors ni l'historial del xat.
Cada petició detecta l'idioma i genera les dues traduccions alhora. Els camps
buits s'han de mantenir buits. Una sortida truncada o incompleta queda pendent;
no es retallen els originals per encaixar-los al límit.

`gemini-2.5-flash-lite:generateContent` retorna 404 amb la clau del projecte
encara que el model surti al llistat, i `gemini-3.1-flash-lite` sí que respon.
El pla gratuït de Gemini 3.1 Flash Lite té **15 RPM**, **250K TPM** i **500 RPD**.
Amb `gemini-3.1-flash-lite` ara s'envia `thinkingLevel: 'minimal'`.

Fonts oficials, consultades el 2 de desembre de 2026:

- [Preus](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.1-flash-lite).
- [Thinking i pressupost zero](https://firebase.google.com/docs/ai-logic/thinking).
- [Límits efectius per projecte](https://ai.google.dev/gemini-api/docs/rate-limits).
- [Quota del vostre projecte a AI Studio](https://aistudio.google.com/rate-limit).

Els límits són per projecte i model, amb RPM, TPM i RPD. Els RPD es reinicien a
mitjanit del Pacífic. No es pot deduir la vostra quota només del nom del model.
En un projecte amb facturació, el nom del model no garanteix consum gratuït:
cal comprovar el tier abans d'activar el job. No s'ha activat facturació durant
aquesta implementació.

### Dimensionament abans d'implementar

La consulta pública del 2026-12-02 a `rhpv-yr4f` va donar **487 registres**
amb el filtre temporal del sync (`data_fi >= 2026-12-02`,
`data_fi <= 2029-12-02`, `data_inici <= 2026-12-09T23:59:59`). La font completa
contenia 69.708 registres. El sync normalitza, descarta i desduplica aquesta
finestra; MongoDB pot acumular històric perquè el sync no l'esborra. Per tant,
487 és una estimació bruta de la finestra, **no un recompte de producció**.
No s'ha consultat la base de dades real del projecte.

Amb N esdeveniments pendents, l'estimació és N peticions, no 6N: tots tres camps
i els dos idiomes es processen junts. Les crides fallides també consumeixen
pressupost. El dry-run dona el recompte del destí seleccionat sense Gemini.

Valors del job programat: lectura per lots de **25**, **10 peticions/minut**,
**400 peticions per execució**. El límit de 10 RPM imposa un mínim d'uns
**40 minuts per passada**, però les crides són seqüencials i, amb la latència de
Gemini, una passada pot durar més, **al voltant d'una hora o més**. L'espera de
RPM es compta entre inicis de peticions, no s'afegeix després de cada resposta.
El que no es tradueixi queda pendent per a la passada següent.
Amb uns **390 pendents** i **500 RPD**, el backfill trigaria
**1 o 2 dies**, segons els errors, els reintents i les dades noves.

El límit de 10 RPM no controla per si sol els TPM: una descripció llarga encara
pot provocar un 429, que deixa la resta pendent.
No executeu en paral·lel el backfill i el cron; els límits són per execució i
no una comptabilitat global de tots els consumidors del projecte.

No executeu el job manualment sense dry-run el mateix dia que el cron: amb 400 peticions per passada i 500 RPD, la segona execució acabaria amb errors 429.

## Execució local

Des de `apps/api-node`, amb variables d'un MongoDB **local de desenvolupament**:

```powershell
npm run events:translate -- --dry-run
npm run events:translate -- --all --dry-run
npm run events:translate -- --all --batch-size 25 --rpm 2 --max-requests 10
```

Sense `--all`, només es processen esdeveniments no acabats. `--all` també inclou
l'històric, útil per al backfill. Repetir la comanda continua els pendents sense
retraduir els completats. `pending` compta candidats trobats durant l'escaneig;
una execució limitada pot aturar l'escaneig quan esgota el pressupost. `deferred`
compta reintents encara no vençuts. Per obtenir el recompte complet feu dry-run.

No es llegeix `.env` automàticament. Per carregar explícitament el de l'arrel:

```powershell
node --env-file=../../.env src/scripts/translateEvents.js --all --dry-run
```

Amb Compose, les variables es passen al contenidor `api-node`:

```powershell
docker compose exec api-node npm run events:translate -- --all --dry-run
docker compose exec api-node npm run events:translate -- --batch-size 25 --rpm 2 --max-requests 10
```

**Comproveu el destí abans d'executar-ho:** el Compose pot apuntar a Atlas
si hi ha `API_MONGO_URI`. Ni tan sols dry-run s'ha d'utilitzar per inspeccionar
producció sense l'autorització corresponent.

## Programació diària

El workflow `.github/workflows/translate-events.yml` usa Node 22 i la mateixa
comanda a les **04:30 UTC**, després del sync de les 04:00 UTC. No és un worker,
no usa change streams i no afegeix cap servei persistent a Render.

Queda **desactivat per defecte**. Per activar-lo després de revisar quota i destí:

1. Secrets del repositori: `EVENT_TRANSLATION_MONGO_URI` (base de dades amb nom
   explícit a la URI) i `EVENT_TRANSLATION_GEMINI_API_KEY`.
2. Variable del repositori: `EVENT_TRANSLATION_MODEL=gemini-3.1-flash-lite`.
3. Variable `EVENT_TRANSLATIONS_ENABLED=true`.
4. El workflow ha de ser a la branca per defecte perquè GitHub executi el cron.

També ofereix execució manual amb dry-run activat per defecte. El workflow
serialitza les seves pròpies execucions i limita cada passada a 400 peticions,
amb lots de 25 i 10 RPM. Amb la latència de Gemini, una passada pot durar al
voltant d'una hora o més: el timeout del workflow és de **120 minuts** i el de
cada crida és de **60 segons** (`EVENT_TRANSLATION_TIMEOUT_MS: '60000'`).
El que no es tradueixi queda pendent per a la passada següent.
GitHub pot retardar el cron; no hi ha dependència d'estat entre Atlas i Actions.
Si el sync triga més de 30 minuts, ajusteu l'hora. Un canvi que arribi després
del job es processarà a la passada següent. No s'han configurat secrets ni
activat el workflow com a part d'aquesta tasca.

## API i proves

Els endpoints que retornen text d'esdeveniment seleccionen idioma amb
`?lang=ca|es|en`, prioritari respecte d'`Accept-Language`:
`GET /events`, `GET /events/search`, `GET /events/:id`, `GET /events/nearby`,
`GET /users/me/favorites`, `GET /users/{id}/favorites`, `GET /users/me/activity`,
`GET /users/me/attended`, `GET /recommendations` i `GET /users/me/calendar`
(només el títol). La capçalera admet variants regionals i pesos q; q=0 s'exclou.
Un `lang` invàlid retorna 400. Sense coincidència es retornen els originals.
Un camp absent o amb hash antic fa fallback al seu original. Les respostes
inclouen `Vary: Accept-Language`. Cap consulta crida Gemini. Les metadades
internes no surten al DTO ni al calendari. La cerca continua consultant els
camps originals: cercar sobre traduccions queda fora d'aquesta tasca.

```powershell
cd apps/api-node
npm run lint
npm run test:coverage -- --runInBand
# MongoDB efímer de test, separat de qualsevol entorn de desenvolupament:
$env:TEST_MONGO_URI='mongodb://127.0.0.1:27018/caliu_event_translations_test'
npm run test:translations:integration
```

La suite d'integració rebutja URI de producció, credencials, opcions i altres
noms de base de dades. Elimina **només la seva BD de test** en acabar. Comprova
upserts del sync real, persistència MongoDB, respostes HTTP, errors, reintents,
hashes, backfill i concurrència, amb el traductor simulat.

La CI existent manté els llindars de Node (90% de línies, 80% de branques).
També executa la integració nova contra un servei efímer `mongo:7`.
SonarCloud no està configurat en aquest checkout: cobertura nova i duplicació
del gate remot s'han de confirmar amb la seva anàlisi, no s'infereixen de Jest.
