import DeviceToken, { DEVICE_PLATFORMS, MAX_TOKEN_LENGTH } from '../models/DeviceToken.js';
import { httpError } from '../domain/httpError.js';
import { validateFields } from '../domain/userValidation.js';

// Un token FCM és text sense espais ni caràcters de control (el seu format exacte el decideix Firebase).
const TOKEN_SHAPE = /^[\x21-\x7E]+$/;

// Retorna el token com a text: mai un objecte que MongoDB pogués interpretar com un operador ({ "$ne": ... }).
function readToken(body) {
  const { token } = body;
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH || !TOKEN_SHAPE.test(token)) {
    throw httpError(400, 'Token del dispositiu no vàlid', 'INVALID_DEVICE_TOKEN');
  }
  return String(token);
}

// PUT /users/me/devices (#270, HU 20): registra (o renova) el token FCM del dispositiu de l'usuari autenticat
// per rebre-hi notificacions push. Idempotent. Si el token era d'un altre usuari (ha canviat de compte al mateix
// dispositiu), passa a ser d'aquest. Queda lligat a la sessió actual: el logout l'esborra.
export async function registerDevice(req, res, next) {
  try {
    validateFields(req.body, ['token', 'platform']);
    const token = readToken(req.body);
    // El valor de la llista, no el del cos: així a MongoDB només hi arriben constants conegudes.
    const platform = DEVICE_PLATFORMS.find((value) => value === req.body.platform);
    if (!platform) {
      throw httpError(400, `Plataforma no vàlida (${DEVICE_PLATFORMS.join(', ')})`, 'INVALID_PLATFORM');
    }
    const update = {
      $set: { userId: String(req.user._id), platform, sessionJti: String(req.authSession.jti), lastSeenAt: new Date() },
    };
    try {
      await DeviceToken.updateOne({ token }, update, { upsert: true, runValidators: true });
    } catch (err) {
      // Dos registres simultanis del mateix token: el segon troba el document creat pel primer i l'actualitza.
      if (err?.code !== 11000) throw err;
      await DeviceToken.updateOne({ token }, update, { runValidators: true });
    }
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
}

// DELETE /users/me/devices (#270): deixa de rebre notificacions en aquest dispositiu. El token va al cos (no a
// l'URL, que acaba als logs). Només esborra tokens propis; respon 204 encara que no n'hi hagués cap.
export async function unregisterDevice(req, res, next) {
  try {
    validateFields(req.body, ['token']);
    await DeviceToken.deleteOne({ token: readToken(req.body), userId: String(req.user._id) });
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
}
