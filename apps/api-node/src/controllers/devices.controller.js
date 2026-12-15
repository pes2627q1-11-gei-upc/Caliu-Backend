import DeviceToken, { DEVICE_PLATFORMS, MAX_TOKEN_LENGTH } from '../models/DeviceToken.js';
import { httpError } from '../domain/httpError.js';
import { validateFields } from '../domain/userValidation.js';

// An FCM token is text without spaces or control characters (its exact format is decided by Firebase).
const TOKEN_SHAPE = /^[\x21-\x7E]+$/;

// Returns the token as text: never an object that MongoDB could read as an operator ({ "$ne": ... }).
function readToken(body) {
  const { token } = body;
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH || !TOKEN_SHAPE.test(token)) {
    throw httpError(400, 'Token del dispositiu no vàlid', 'INVALID_DEVICE_TOKEN');
  }
  return String(token);
}

// PUT /users/me/devices (#270, HU 20): registers (or renews) the FCM token of the authenticated user's device
// to receive push notifications on it. Idempotent. If the token belonged to another user (they switched accounts on the
// same device), it now belongs to this one. It is tied to the current session: logout deletes it.
export async function registerDevice(req, res, next) {
  try {
    validateFields(req.body, ['token', 'platform']);
    const token = readToken(req.body);
    // The value from the list, not the one from the body: this way only known constants reach MongoDB.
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
      // Two simultaneous registrations of the same token: the second finds the document created by the first and
      // updates it.
      if (err?.code !== 11000) throw err;
      await DeviceToken.updateOne({ token }, update, { runValidators: true });
    }
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
}

// DELETE /users/me/devices (#270): stops receiving notifications on this device. The token goes in the body (not in
// the URL, which ends up in logs). Only deletes own tokens; responds 204 even if there was none.
export async function unregisterDevice(req, res, next) {
  try {
    validateFields(req.body, ['token']);
    await DeviceToken.deleteOne({ token: readToken(req.body), userId: String(req.user._id) });
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
}
