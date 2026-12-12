# Arquitectura — Caliu

```mermaid
flowchart LR
  APP["Flutter app\nCaliu-FrontEnd"] -->|HTTP JSON| API["api-node\nExpress :3000"]
  API --> MONGO[(MongoDB\nlocal o Atlas)]
  API -->|JWT intern| PY["python-service\nFastAPI"]
  TRIGGER["Atlas Trigger\n/ docs/atlas"] --> MONGO
  OPEN["Dades Obertes\nGenCat"] --> TRIGGER
```

## Components

| Peça | Repo / path | Rol |
|------|-------------|-----|
| App mòbil | Caliu-FrontEnd | Mapa, cerca, fitxa; consumeix només l’API |
| api-node | `apps/api-node` | REST i proxy autenticat cap al servei Python |
| python-service | `apps/python-service` | Servei auxiliar intern a Docker |
| MongoDB | Compose o Atlas | Col·leccions `esdeveniments`, `xatsEsdeveniment`, `missatgesEsdeveniment`, `tokensDispositiu`, `recordatorisEnviats`, `enllacosCompartits`, `estatSincronitzacio`, `sessionsXatbot`, `missatgesXatbot` i `accionsModeracio` (registre de moderació, #324) |
| Ingesta | Atlas Trigger + `docs/atlas/` | Omple la BD des de dades obertes, de matinada (04:00 UTC); una petició que falla per saturació o connexió es reintenta al moment amb esperes de 2, 4 i 8 s (màxim 3 reintents per execució, cadascun amb una línia al log); si continua fallant, la ingesta es cancel·la sense escriure res i es reintenta més tard dins la franja (l'últim intent possible és el tick de les 06:30 UTC); l'estat dels reintents es desa a `estatSincronitzacio`. Cada error deixa una línia `Error de la ingesta [tipus]` als logs d'Atlas i cada execució, una línia `Resum de la ingesta`; el resum també es desa a `estatSincronitzacio` (`ultimaExecucio` i `historial` amb les 30 últimes execucions) |
| Enllaços compartits | `apps/api-node/src/routes/shareLinks.routes.js` | `POST /share-links` (#341) desa a `enllacosCompartits` un codi aleatori i la llista d'esdeveniments triats; la URL és `<PUBLIC_SHARE_BASE_URL>/s/<codi>`. `GET /share-links/{code}` (#342, pública) en retorna els esdeveniments amb l'estat (`upcoming`, `past` o `missing`). `GET /s/{code}` (#344, pública) és la pàgina web que obre l'enllaç: HTML generat al servidor, sense JavaScript, en català, castellà o anglès. Guarda qui l'ha creat només per control d'abusos i no surt mai a la consulta pública (RNF-12) |
| Recordatoris | `apps/api-node/src/jobs/eventReminders.js` | Cada 5 minuts, envia una notificació push (FCM) a qui té «Hi aniré» 1 h abans de l'acte, amb l'hora i els minuts llegits de l'horari desat (`schedule`, p. ex. «A les 21.30 h»), o a les 09:00 si l'acte no té hora. Sense Firebase configurat no fa res. Cada persona el rep un cop (`recordatorisEnviats`). Amb el servidor adormit (Render gratuït), s'envia en despertar si l'acte encara no ha començat |

## Contracte

- Fitxer font de veritat: [`openapi.yaml`](openapi.yaml)
- Coordenades GeoJSON: `[lng, lat]`
- Errors: `{ "error": "missatge" }`

## Entorns

| Entorn | API | Dades |
|--------|-----|--------|
| Dev local | `localhost:3000` + Compose | Seed o Atlas |
| Mòbil físic | `http://IP_PC:3000` | Mateixa API |
| Demo / profe | URL pública HTTPS | Atlas preferiblement |
