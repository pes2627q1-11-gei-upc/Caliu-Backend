# Accés amb Google

Al projecte de Google Cloud de Cultura’t, configura el públic i la pantalla de consentiment de Caliu. Crea un client Android amb l’applicationId definitiu de Flutter i l’empremta SHA-1 del certificat de signatura de cada build que s’ha de validar. Crea un client web al mateix projecte. Configura el seu identificador a GOOGLE_WEB_CLIENT_ID al backend i com a serverClientId al client Android. L’API rep un ID token amb aquesta audiència. El client secret no s’envia a l’aplicació.

Configura TERMS_VERSION amb l’identificador del text publicat pel grup i mostra aquesta versió abans de crear un compte. Comprova amb un dispositiu Android el registre, un segon accés i la cancel·lació. Els identificadors de prova i producció han de correspondre al projecte i certificat correctes.

L’applicationId actual de la branca development de Flutter és com.example.caliu. Cal confirmar-lo abans de donar d’alta els clients. Un primer POST /auth/google amb idToken pot retornar 409 i el codi GOOGLE_REGISTRATION_REQUIRED. En aquest cas Flutter mostra la tria de username i els termes i repeteix el POST amb el mateix token vigent, username i acceptedTermsVersion.

Flutter consulta GET /auth/terms abans del registre. Mostra el document HTTPS de TERMS_URL i envia la versió retornada només després de l’acceptació. En publicar termes nous cal actualitzar TERMS_URL i TERMS_VERSION conjuntament. Si el servei retorna 503 amb TERMS_NOT_CONFIGURED, cal revisar la configuració.
