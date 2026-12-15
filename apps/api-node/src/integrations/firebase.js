// Firebase Admin to send push notifications with FCM (#270, HU 20).
//
// The service account credentials come from FIREBASE_SERVICE_ACCOUNT, never from the repository: the JSON that
// the Firebase console downloads, as is or in base64 (more convenient on a single line in Render). Without this
// variable the API works the same and notifications are not sent. `firebase-admin` is a large library: it is only
// loaded if Firebase is configured.
const REQUIRED_FIELDS = ['project_id', 'client_email', 'private_key'];

export class FirebaseConfigError extends Error {
  name = 'FirebaseConfigError';
}

// Returns the service account or null if it is not configured. Throws FirebaseConfigError if the value is not valid.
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

// Firebase Cloud Messaging client, initialized only once. null if Firebase is not configured.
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

// Tests only: forgets the client to read the configuration again.
export function resetFirebaseMessaging() {
  messaging = undefined;
}
