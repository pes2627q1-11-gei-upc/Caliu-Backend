# Desplegament — Caliu

Com tornar a deixar l’API i l’app accessibles fora del PC local.

## API a Render

URL actual: **https://caliu-api.onrender.com**

| Comprovació | URL |
|-------------|-----|
| Health | https://caliu-api.onrender.com/health |
| Esdeveniments | https://caliu-api.onrender.com/events?limit=3 |
| Swagger UI | https://caliu-api.onrender.com/api-docs/ |

### Config del Web Service (resum)

| Camp | Valor |
|------|--------|
| Repo | `Caliu-Backend` |
| Root Directory | Buit (arrel del repositori) |
| Dockerfile Path | `apps/api-node/Dockerfile` |
| Docker Build Context Directory | `.` |
| `MONGO_URI` | URI d’Atlas amb `/Caliu?...` |
| `JWT_SECRET` | string llarg (només a Render) |
| `FIREBASE_SERVICE_ACCOUNT` | Opcional: JSON del compte de servei de Firebase (o en base64) per a les notificacions push (#270). Secret: només a Render. Sense ella, no s’envien notificacions |
| `PUBLIC_SHARE_BASE_URL` | Opcional: base de les URL dels enllaços compartits d’esdeveniments (`<base>/s/<codi>`, #341). La pàgina pública la serveix la mateixa API (#344): es pot deixar buida i s’usa `PUBLIC_API_URL` (o, a Render, `RENDER_EXTERNAL_URL`). Només cal si es publica en un altre domini |
| `CORS_ORIGINS` | `http://localhost:5000,https://pes2627q1-11-gei-upc.github.io` (Flutter Web de testing) |

`PORT` el posa Render sol.

Quan es publiqui Swagger UI, actualitzeu aquests tres camps alhora a **Settings → Build & Deploy**. El context a l’arrel permet incloure `docs/openapi.yaml` a la imatge. Seleccioneu Render a `/api-docs/` i executeu `GET /health` per comprovar el desplegament.

### Recuperació de contrasenya amb Gmail API (HU #57)

El backend envia els codis des d’una única bústia autoritzada. El projecte de correu és `caliu-email-service`. El client de [login amb Google](google-login.md) és independent i utilitza `GOOGLE_WEB_CLIENT_ID`.

#### Autoritzar la bústia

1. A [Google Cloud](https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=caliu-email-service), habiliteu Gmail API. A Google Auth Platform, manteniu el públic **Intern** de la UPC. La bústia que autoritza l’enviament ha de pertànyer a l’organització.
2. A **Accés a les dades**, seleccioneu i deseu només `https://www.googleapis.com/auth/gmail.send`. A **Clients**, utilitzeu el client web del backend o creeu-ne un si encara no existeix. Afegiu `https://developers.google.com/oauthplayground` com a URI de redirecció autoritzat.
3. A [OAuth Playground](https://developers.google.com/oauthplayground/), obriu l’engranatge. Seleccioneu **Server-side**, **Offline** i **Consent**. Marqueu **Use your own OAuth credentials** i introduïu l’ID i el secret del client de correu.
4. Al pas 1, introduïu el permís complet de l’apartat 2 i premeu **Authorize APIs** amb la bústia emissora. Al pas 2, premeu **Exchange authorization code for tokens** i conserveu el **Refresh token**. El backend renova l’access token automàticament.

#### Configurar Render

Al servei de l’API Node, deseu aquestes variables a **Environment** i redesplegueu la versió que inclou la PR #165.

| Variable | Valor |
|---|---|
| `GMAIL_CLIENT_ID` | ID del client OAuth web de correu |
| `GMAIL_CLIENT_SECRET` | Secret del mateix client |
| `GMAIL_REFRESH_TOKEN` | Refresh token de la bústia emissora |
| `RESET_EMAIL_FROM` | Adreça de la bústia autoritzada |

Manteniu el secret i els tokens fora de Git, Flutter, captures i registres. Amb les tres variables de Gmail i el remitent configurats, Gmail té prioritat. Si l’enviament falla, el backend no reenvia el codi per Resend.

#### Validar i renovar

- Amb un compte de prova de Caliu amb contrasenya i una altra bústia, demaneu un codi a `POST /auth/forgot-password` amb `email`. El `202` confirma la recepció de la petició. Comproveu que arriba el correu. Un `503` indica que falta configuració.
- Abans de 30 minuts, envieu `token` i `password` a `POST /auth/reset-password`. Espereu `204`, verifiqueu que només funciona la contrasenya nova i que reutilitzar el codi retorna `400`. Després activeu `PASSWORD_RESET=true` i recompileu el frontend.
- Si Render registra «Error enviant el correu de recuperació», reviseu les credencials i l’autorització de la bústia. Si el token s’ha revocat, repetiu els passos 3 i 4, actualitzeu Render i torneu a provar l’enviament. La [regla dels set dies](https://developers.google.com/identity/protocols/oauth2#expiration) per a `gmail.send` s’aplica a públic extern en mode de proves. El projecte intern de la UPC queda fora d’aquesta regla.

### Restricció de la clau de Google Maps

La clau de Maps no es configura ni s'utilitza en aquest backend: la web Flutter
la carrega directament des del navegador a `maps.googleapis.com`. `CORS_ORIGINS`
només controla les peticions del navegador a l'API de Caliu; no restringeix l'ús
de la clau de Google Maps. La restricció s'ha d'aplicar a la credencial a Google
Cloud Console → **APIs i serveis → Credencials**.

La configuració actual del frontend reutilitza la clau d'Android per a Flutter
Web. No s'ha de limitar aquesta mateixa clau a referents HTTP perquè deixaria de
funcionar a Android. Cal crear dues claus separades:

1. **Clau web**: *Restriccions d'aplicació → Llocs web (referents HTTP)*. Permet
   només aquests referents:
   - `http://localhost:5000/*` (desenvolupament local; el port 5000 és fixat per
     `scripts/run-web.ps1` del frontend).
   - `https://pes2627q1-11-gei-upc.github.io/Caliu-FrontEnd/*` (Flutter Web a
     GitHub Pages).

   A *Restriccions d'API*, permet només **Maps JavaScript API**. El frontend ha
   de llegir aquesta clau web en `web/maps_config.js`; per al desplegament de
   GitHub Actions, configureu-la com un secret separat (per exemple,
   `MAPS_WEB_API_KEY`) i actualitzeu el workflow i `scripts/run-web.ps1` del
   repositori `Caliu-FrontEnd` perquè no injectin la clau d'Android a la web.
2. **Clau Android**: restringiu-la a l'aplicació Android (nom del paquet i
   empremta SHA-1 de signatura) i, a *Restriccions d'API*, a **Maps SDK for
   Android**. Manteniu-la a `android/local.properties` i al secret de CI que
   genera l'APK; no la poseu a la configuració web.

Cal activar **Maps JavaScript API** al projecte de Google Cloud. Aquestes
restriccions són configuració externa i no es poden aplicar des d'aquest
repositori. Fins que les dues claus i el frontend no estiguin actualitzats,
Google Maps Web pot quedar sense funcionar; no es considera completat només
amb limitar CORS o documentar aquests passos.

**Comprovar-ho després de configurar les claus:**

1. Obriu el mapa des de `http://localhost:5000` i des de
   `https://pes2627q1-11-gei-upc.github.io/Caliu-FrontEnd/`; en tots dos casos
   s'ha de carregar.
2. Serviu/proveu la mateixa web des d'un origen no permès, per exemple
   `http://localhost:5001`. A les eines de desenvolupador del navegador, la
   consola ha d'indicar `RefererNotAllowedMapError` i el mapa no s'ha de
   carregar. Google pot respondre amb un recurs JavaScript tot i rebutjar-ne
   l'ús; el senyal de rebuig és aquest error i que el mapa no funcioni, no
   necessàriament un HTTP 403.
3. Proveu també l'APK per confirmar que la clau Android continua carregant el
   mapa. No feu servir la clau real en proves amb `curl` ni la publiqueu als
   logs.

### Notes

- El pla free **s’adorm**: la primera petició després d’una estona pot trigar ~30–60 s.
- **No** executeu `npm run seed` contra Atlas.
- Network Access d’Atlas ha de permetre Render (`0.0.0.0/0` o les IPs que indiquin).

### Redeploy

1. Fusionar a `development`, la branca que desplega Render (o Manual Deploy a Render). A **Settings → Build & Deploy → Auto-Deploy**, l'opció ha de ser **After CI Checks Pass**: així Render no desplega cap commit si `test-node` o `test-python` fallen.
2. Mirar logs: `Connectat a MongoDB` + `api-node escoltant…`.
3. Provar `/health`.

## App (APK)

Des de [Caliu-FrontEnd](https://github.com/pes2627q1-11-gei-upc/Caliu-FrontEnd):

```powershell
cd Caliu-FrontEnd
flutter build apk --dart-define=API_BASE_URL=https://caliu-api.onrender.com
```

Fitxer: `build\app\outputs\flutter-apk\app-release.apk`

Instal·lar al mòbil → pestanya **Perfil** → ha de sortir Connectat amb la URL d’HTTPS.

## Local (recordatori)

- Docker: `docker compose up -d mongo api-node`
- Mòbil USB: `.\scripts\run-mobil.ps1` al front (`adb reverse`)
