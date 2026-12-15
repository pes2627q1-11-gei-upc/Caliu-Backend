# Caliu · Backend

<p align="center">
  <img src="docs/assets/banner.svg" alt="Caliu: Sent el Caliu, enamora’t de la cultura catalana" width="100%">
</p>

API i serveis de **Caliu**: descoberta d’esdeveniments culturals a Catalunya (equip **Cultura't** · PES FIB-UPC · grup 11).

<p align="center">
  <a href="https://github.com/pes2627q1-11-gei-upc/Caliu-Backend/actions/workflows/ci-node.yml"><img src="https://github.com/pes2627q1-11-gei-upc/Caliu-Backend/actions/workflows/ci-node.yml/badge.svg?branch=main" alt="CI api-node"></a>
  <a href="https://github.com/pes2627q1-11-gei-upc/Caliu-Backend/actions/workflows/ci-python.yml"><img src="https://github.com/pes2627q1-11-gei-upc/Caliu-Backend/actions/workflows/ci-python.yml/badge.svg?branch=main" alt="CI python-service"></a>
  <img src="https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white" alt="Node.js">
  <img src="https://img.shields.io/badge/MongoDB-Atlas%20%2F%20local-47A248?logo=mongodb&logoColor=white" alt="MongoDB">
  <img src="https://img.shields.io/badge/OpenAPI-3.0-85EA2D?logo=openapiinitiative&logoColor=black" alt="OpenAPI">
</p>

<p align="center">
  <a href="docs/onboarding.md"><b>Onboarding</b></a> ·
  <a href="docs/deploy.md"><b>Deploy</b></a> ·
  <a href="docs/sprint-1.md"><b>Sprint 1</b></a> ·
  <a href="https://caliu-api.onrender.com/api-docs/"><b>Swagger UI</b></a> ·
  <a href="docs/openapi.yaml"><b>OpenAPI</b></a> ·
  <a href="docs/arquitectura.md"><b>Arquitectura</b></a> ·
  <a href="docs/recomanador.md"><b>Recomanador</b></a> ·
  <a href="CONTRIBUTING.md"><b>Contribuir</b></a> ·
  <a href="https://github.com/pes2627q1-11-gei-upc/Caliu-FrontEnd"><b>FrontEnd</b></a>
</p>

## Què fa

- Exposa una **API REST** (`api-node`) per llistar i consultar esdeveniments amb filtres (text, categoria, geolocalització, dates).
- Persisteix a **MongoDB** (Docker local o Atlas).
- Inclou un **python-service** (FastAPI) preparat per lògica auxiliar (p. ex. IA); avui amb healthcheck.
- La sincronització amb dades obertes de Catalunya pot viure a **Atlas Triggers** (`docs/atlas/`).

## Arrencada ràpida

Requisits: [Docker Desktop](https://www.docker.com/products/docker-desktop/) i Git.

```powershell
git clone https://github.com/pes2627q1-11-gei-upc/Caliu-Backend.git
cd Caliu-Backend
copy .env.example .env
# Edita .env (MONGO_*, JWT_SECRET). Per Atlas, omple API_MONGO_URI.
docker compose up -d --build
curl.exe http://localhost:3000/health
```

Resposta esperada: `{"status":"ok","service":"api-node"}`.

### Dades de prova (Mongo local)

Amb el compose en marxa i **sense** `API_MONGO_URI` (BD local del contenidor):

```powershell
docker compose exec api-node npm run seed
curl.exe "http://localhost:3000/events?lat=41.3851&lng=2.1734&radiusKm=50&limit=5"
```

> **No** executeu `seed` contra Atlas: només crea documents `source: seed` i la BD d’Atlas és la de dades reals.

### Port i serveis

| Servei | Port / accés |
|--------|----------------|
| `api-node` | `http://localhost:3000` (`NODE_PORT` al `.env`) |
| `mongo` | intern a Docker (o Atlas via `API_MONGO_URI`) |
| `python-service` | només xarxa Docker (`PYTHON_SERVICE_URL`) |

## API pública (Render)

Desplegada a: **https://caliu-api.onrender.com**

- Health: https://caliu-api.onrender.com/health  
- Exemple: https://caliu-api.onrender.com/events?limit=3  

Servei Docker a Render amb context d’imatge a l’arrel del repositori i variable `MONGO_URI` (Atlas). [Configuració de desplegament](docs/deploy.md#config-del-web-service-resum)
Al pla free pot adormir-se: la primera petició després d’una estona pot trigar ~30–60 s.

El front (APK / `flutter run`) ha d’usar:

```text
--dart-define=API_BASE_URL=https://caliu-api.onrender.com
```

## Secrets

El repositori és públic: **mai** pugeu `.env`, claus d’Atlas ni API keys.

1. Copieu [`.env.example`](.env.example) → `.env`
2. Demaneu els valors reals a l’equip per un canal segur
3. `.env` ja està al [`.gitignore`](.gitignore)

## Contracte API

`POST /auth/login` accepta `identifier` (correu o nom d'usuari) i `password`.
Els noms d'usuari es comparen sense distingir majúscules. Per compatibilitat amb l'APK,
també s'accepta `email` en lloc d'`identifier`; cal enviar exactament un dels dos camps.
Els comptes antics sense nom d'usuari poden continuar entrant amb el correu.

El login compara contrasenyes amb bcrypt (cost 12), també quan el compte no existeix:
el hash de farciment es genera una sola vegada per procés abans d'acceptar peticions,
amb dades aleatòries. No correspon a cap compte ni requereix configuració o secrets nous.
Les consultes de preferits, xat i autenticació validen els identificadors abans de MongoDB.
Els objectes o arrays als identificadors de preferits i xat es rebutgen amb 400.
Els tokens absents o invàlids (inclosos els claims `sub` o `jti` amb tipus objecte o array)
retornen 401; al WebSocket, els claims invàlids tanquen la connexió amb 4004, sense error intern.

El contracte compartit amb el front és [`docs/openapi.yaml`](docs/openapi.yaml).

Obriu Swagger UI a [Render](https://caliu-api.onrender.com/api-docs/) o, amb Docker Compose en marxa, a [localhost:3000](http://localhost:3000/api-docs/). Seleccioneu el servidor corresponent i proveu `GET /health` amb **Try it out**.

Endpoints principals:

| Mètode | Ruta | Descripció |
|--------|------|------------|
| `GET` | `/health` | Estat del servei |
| `GET` | `/events` | Llista amb filtres i paginació |
| `GET` | `/events/categories` | Categories disponibles |
| `GET` | `/events/locations` | Parelles úniques de comarca i municipi amb esdeveniments disponibles |
| `GET` | `/events/:id` | Detall d’un esdeveniment |
| `GET` | `/ext/v1/events` | Agenda per dates i zona per a altres equips (clau `X-API-Key`) |

Coordenades en ordre **GeoJSON** `[lng, lat]`. Errors: `{ "error": "…" }`.

### Administradors

Cada compte té un rol, `user` o `admin` (#321). Els endpoints de moderació (les rutes de `/admin` i l'enviament d'avisos, `POST /users/:id/warnings`) només els poden fer servir els administradors; la resta d'usuaris reben `403` amb `{ "error": "Cal ser administrador", "code": "ADMIN_REQUIRED" }`. El rol es llegeix de MongoDB a cada petició, així que un canvi té efecte de seguida, sense tornar a iniciar sessió.

L'API no permet canviar el rol. Per fer administrador un compte (o tornar-lo a `user`), cal accés a la BD:

```bash
cd apps/api-node
MONGO_URI=... npm run users:role -- correu@example.cat admin
```

Un administrador pot bloquejar i desbloquejar comptes (#322) amb `POST /admin/users/:id/block` i `POST /admin/users/:id/unblock`, sempre amb un motiu (`{ "reason": "…" }`, fins a 500 caràcters). En bloquejar, tots els tokens del compte deixen de valer a l'instant, se n'esborren les sessions i els dispositius de notificacions, i els seus WebSockets es tanquen amb el codi `4005`. Mentre estigui bloquejat, el login respon `403` amb el codi `ACCOUNT_BLOCKED` (només si la contrasenya és correcta), i el login amb Google també. Cap administrador es pot bloquejar, tampoc un mateix.

Cada bloqueig, desbloqueig i avís (#323) queda registrat a la col·lecció `accionsModeracio` (#324): qui l'ha fet, a qui, quan i el motiu (en un avís, el text). Els administradors el poden consultar amb `GET /admin/moderation-actions` (filtres `userId` i `action` — `block`, `unblock` o `warning` —, paginat amb `page` i `limit`).

Per al panell d'administració (HU #237), `GET /admin/users` llista els usuaris amb el seu estat (`active` o `blocked`), amb cerca per nom o correu (`q`) i filtres `status` i `role`, paginat amb `page` i `limit` (#332). L'historial de moderació es pot filtrar també per administrador (`adminId`) i dates (`from`, `to`), i `GET /admin/users/:id/moderation-actions` retorna l'estat actual d'un usuari amb el seu historial (#333). `GET /admin/stats` dona el resum del panell: usuaris (total, administradors i bloquejats), esdeveniments al catàleg i arxivats, i la data i el resultat de l'última sincronització de l'Agenda Cultural (#334).

## Stack

| Peça | Tecnologia |
|------|------------|
| API | Node.js + Express + Mongoose |
| Servei auxiliar | Python + FastAPI |
| Dades | MongoDB 7 (Compose) / Atlas |
| Contracte | OpenAPI 3 |
| CI | GitHub Actions (`ci-node`, `ci-python`) |
| Infra local | Docker Compose |

## Estructura

```
Caliu-Backend/
├── apps/
│   ├── api-node/          # REST + tests Jest
│   └── python-service/    # FastAPI + pytest
├── docs/
│   ├── openapi.yaml
│   └── atlas/             # scripts / trigger d’ingesta
├── docker-compose.yml
├── .env.example
└── .github/workflows/
```

## Tests

Traduccions persistides d'esdeveniments (job diari, backfill, quota i proves):
[guia de traduccions](docs/event-translations.md).

```powershell
# api-node
cd apps/api-node
npm install
npm test

# python-service
cd apps/python-service
pip install -r requirements-dev.txt   # runtime + tests (CI)
python -m pytest
```

A cada PR cap a `development` o `main`, la CI executa automàticament `test-node` i `test-python`. Totes dues són obligatòries per fusionar: si un test falla, la PR no es pot fusionar i el canvi no arriba a `development` ni, per tant, a Render.

`test-node` també executa la ingesta de punta a punta amb MongoDB real (#293): el trigger d'Atlas (`docs/atlas/daily_agenda_sync.js`) descarrega registres reals de l'Agenda Cultural desats a `apps/api-node/tests/fixtures/agenda-cultural.json`, els desa i es comprova que l'API els serveix. També prova els reintents i el registre d'errors (#281) contra una API de Dades Obertes simulada per HTTP (`apps/api-node/tests/agendaApiServer.js`), amb errors de xarxa i esperes reals (uns 30 s). Per executar-la en local cal un MongoDB efímer, p. ex. `docker run --rm -p 27017:27017 mongo:7`:

```bash
cd apps/api-node
TEST_MONGO_URI=mongodb://127.0.0.1:27017/caliu_events_integration_test npm run test:ingestion:integration
```

`test-node` també prova la moderació d'usuaris amb MongoDB real (HU #235): rols, bloqueig, invalidació de sessions, registre de les accions i permisos de tots els endpoints de `/admin` (sense sessió 401, usuari normal 403, administrador permès).

```bash
cd apps/api-node
TEST_MONGO_URI=mongodb://127.0.0.1:27017/caliu_moderation_integration_test npm run test:moderation:integration
```

I el panell d'administració (HU #237): llistat i cerca d'usuaris, historial de moderació, resum i permisos de tots els endpoints que fa servir el panell (#335).

```bash
cd apps/api-node
TEST_MONGO_URI=mongodb://127.0.0.1:27017/caliu_admin_integration_test npm run test:admin:integration
```

## Com treballem

- Branques `main` / `development` i `feature/<id>-<nom>` → PR (vegeu [CONTRIBUTING.md](CONTRIBUTING.md) i [docs/git-workflow.md](docs/git-workflow.md))
- Commits: `task #<id>: resum en imperatiu` (≤ 50 caràcters el resum)
- El front consumeix només aquesta API: [Caliu-FrontEnd](https://github.com/pes2627q1-11-gei-upc/Caliu-FrontEnd)

## Equip

**Cultura't · Caliu** — PES 2026-27 Q1 · FIB-UPC · grup 11.

Gestió de tasques a **Taiga** (projecte *Cultura't - Caliu*; enllaç intern de l’equip).
