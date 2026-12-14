import { parseLocationBody } from '../domain/nearbyEvents.js';
import User from '../models/User.js';

// PUT /users/me/location (#401, HU 20): ubicació aproximada de l'usuari per avisar-lo dels esdeveniments nous a prop.
// L'app només l'envia si té el permís i l'usuari no ha desactivat la ubicació. Es desa arrodonida (uns 1 km) i
// substitueix l'anterior: no se'n guarda cap historial. Respon 204.
export async function putLocation(req, res, next) {
  try {
    const { lat, lng } = parseLocationBody(req.body);
    await User.updateOne({ _id: req.user._id }, { $set: { approxLocation: { lat, lng, updatedAt: new Date() } } });
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
}

// DELETE /users/me/location (#401): l'app l'esborra quan l'usuari desactiva la ubicació. Idempotent. Respon 204.
export async function deleteLocation(req, res, next) {
  try {
    await User.updateOne({ _id: req.user._id }, { $unset: { approxLocation: 1 } });
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
}
