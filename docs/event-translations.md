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
EVENT_TRANSLATION_MODEL=gemini-2.5-flash-lite
EVENT_TRANSLATION_MAX_OUTPUT_TOKENS=4096
```

La clau continua a `GEMINI_API_KEY`. `EVENT_TRANSLATION_MODEL` és independent
de `GEMINI_MODEL` (xatbot); no hi ha fallback automàtic a un model més car.
El límit de sortida és configurable entre 256 i 8192 tokens. Les crides tenen
`temperature: 0`, `thinkingConfig: { thinkingBudget: 0 }`, JSON com a sortida,
i només envien `title`, `description` i `schedule` com a dades de l'esdeveniment.
No s'envien identificadors, metadades, traduccions anteriors ni l'historial del xat.
Cada petició detecta l'idioma i genera les dues traduccions alhora. Els camps
buits s'han de mantenir buits. Una sortida truncada o incompleta queda pendent;
no es retallen els originals per encaixar-los al límit.

La documentació oficial presenta 2.5 Flash-Lite amb pla gratuït i tarifes de
pagament inferiors a les versions Flash-Lite més noves. Permet desactivar del tot
el thinking. **La disponibilitat de 2.5 està restringida a projectes amb ús previ.**
Comproveu el selector de models de [Google AI Studio](https://aistudio.google.com/?model=gemini-2.5-flash-lite)
i el vostre projecte. Copieu l'identificador del model de «Get code» o consulteu
la seva [fitxa oficial](https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash-lite).
Si no hi teniu accés, no activeu el job encara: els models 3.x no permeten
desactivar completament el thinking i caldrà acordar aquest canvi de requisit.
No s'ha verificat la disponibilitat amb cap clau real.

Fonts oficials, consultades el 2 de desembre de 2026:

- [Preus](https://ai.google.dev/gemini-api/docs/pricing#gemini-2.5-flash-lite).
- [Thinking i pressupost zero](https://firebase.google.com/docs/ai-logic/thinking).
- [Límits efectius per projecte](https://ai.google.dev/gemini-api/docs/rate-limits).
- [Quota del vostre projecte a AI Studio](https://aistudio.google.com/rate-limit).

Els límits són per projecte i model, amb RPM, TPM i RPD. Els RPD es reinicien a
mitjanit del Pacífic. No es pot deduir la vostra quota només del nom del model.
En un projecte amb facturació, el nom del model no garanteix consum gratuït:
cal comprovar el tier abans d'activar el job. No s'ha activat facturació ni s'ha
fet cap crida a Gemini durant aquesta implementació.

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

Valors inicials: lectura per lots de **25**, **2 peticions/minut**,
**10 intents per execució**. Per a 487 pendents serien aproximadament
49 passades i fins a 244 minuts d'espaiat a 2 RPM, sense comptar latència ni errors
(cada passada comença sense esperar).
Amb una passada al dia el backfill trigaria unes 49 jornades si no entren dades
noves. Aquest límit conservador no garanteix cobrir el volum diari real:
després de confirmar la quota, cal ajustar el pressupost al ritme d'entrada.

Comparació condicionada, no quota atribuïda al compte: amb 20 RPD disponibles,
487 peticions exigirien almenys 25 dies si es dediqués tota la quota al backfill;
amb 100 RPD, almenys 5 dies. El límit de 2 RPM no controla per si sol els TPM:
una descripció llarga encara pot provocar un 429, que deixa la resta pendent.
No executeu en paral·lel el backfill i el cron; els límits són per execució i
no una comptabilitat global de tots els consumidors del projecte.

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
2. Variable del repositori: `EVENT_TRANSLATION_MODEL=gemini-2.5-flash-lite`.
3. Variable `EVENT_TRANSLATIONS_ENABLED=true`.
4. El workflow ha de ser a la branca per defecte perquè GitHub executi el cron.

També ofereix execució manual amb dry-run activat per defecte. El workflow
serialitza les seves pròpies execucions i limita cada passada a 10 intents.
GitHub pot retardar el cron; no hi ha dependència d'estat entre Atlas i Actions.
Si el sync triga més de 30 minuts, ajusteu l'hora. Un canvi que arribi després
del job es processarà a la passada següent. No s'han configurat secrets ni
activat el workflow com a part d'aquesta tasca.

## API i proves

Només `GET /events`, `GET /events/search` i `GET /events/:id` seleccionen idioma
amb `?lang=ca|es|en`, prioritari respecte d'`Accept-Language`. La capçalera
admet variants regionals i pesos q; q=0 s'exclou. Un `lang` invàlid retorna 400.
Sense coincidència es retornen els originals. Un camp absent o amb hash antic
fa fallback al seu original. Les respostes inclouen `Vary: Accept-Language`.
Cap consulta crida Gemini. Les metadades internes no surten al DTO d'esdeveniment.
Els altres endpoints conserven el text original. La cerca continua consultant
els camps originals: cercar sobre traduccions queda fora d'aquesta tasca.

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
