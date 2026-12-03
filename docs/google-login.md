# Accés amb Google

Al projecte de Google Cloud de Cultura’t, configura el públic i la pantalla de consentiment de Caliu. Crea un client Android amb l’applicationId definitiu de Flutter i l’empremta SHA-1 del certificat de signatura de cada build que s’ha de validar. Crea un client web al mateix projecte. Configura el seu identificador a GOOGLE_WEB_CLIENT_ID al backend i com a serverClientId al client Android. L’API rep un ID token amb aquesta audiència. El client secret no s’envia a l’aplicació.

Configura TERMS_VERSION amb l’identificador del text publicat pel grup i mostra aquesta versió abans de crear un compte. Comprova amb un dispositiu Android el registre, un segon accés i la cancel·lació. Els identificadors de prova i producció han de correspondre al projecte i certificat correctes.
