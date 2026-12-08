// Firebase Admin per enviar notificacions push amb FCM (#270, HU 20).
//
// Les credencials del compte de servei arriben per FIREBASE_SERVICE_ACCOUNT, mai pel repositori: el JSON que
// descarrega la consola de Firebase, tal qual o en base64 (més còmode en una sola línia a Render). Sense aquesta
// variable l'API funciona igual i les notificacions no s'envien. `firebase-admin` és una llibreria gran: només es
// carrega si Firebase està configurat.
const REQUIRED_FIELDS = ['project_id', 'client_email', 'private_key'];

export class FirebaseConfigError extends Error {
  name = 'FirebaseConfigError';
}

// Retorna el compte de servei o null si no està configurat. Llença FirebaseConfigError si el valor no és vàlid.
export function parseServiceAccount(raw = process.env.FIREBASE_SERVICE_ACCOUNT) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const text = raw.trim().startsWith('{') ? raw.trim() : Buffer.from(raw.trim(), 'base64').toString('utf8');
  let account;
  try {
    account = JSON.parse(text);
  } catch {
    throw new FirebaseConfigError('FIREBASE_SERVICE_ACCOUNT no és un JSON vàlid (ni en base64)');
  }
  if (!account || REQUIRED_FIELDS.some((field) => typeof account[field] !== 'string' || !account[field])) {
    throw new FirebaseConfigError(`FIREBASE_SERVICE_ACCOUNT ha de tenir ${REQUIRED_FIELDS.join(', ')}`);
  }
  return account;
}

let messaging;

// Client de Firebase Cloud Messaging, inicialitzat un sol cop. null si Firebase no està configurat.
export async function getFirebaseMessaging() {
  messaging ??= (async () => {
    const account = parseServiceAccount();
    if (!account) return null;
    const [{ cert, initializeApp }, { getMessaging }] = await Promise.all([
      import('firebase-admin/app'), import('firebase-admin/messaging'),
    ]);
    return getMessaging(initializeApp({ credential: cert(account) }, 'caliu'));
  })();
  return messaging;
}

// Només per als tests: oblida el client per tornar a llegir la configuració.
export function resetFirebaseMessaging() {
  messaging = undefined;
}
