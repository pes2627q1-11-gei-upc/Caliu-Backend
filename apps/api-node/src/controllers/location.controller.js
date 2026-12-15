import { parseLocationBody } from '../domain/nearbyEvents.js';
import User from '../models/User.js';

// PUT /users/me/location (#401, HU 20): approximate location of the user to notify them of new nearby events.
// The app only sends it if it has the permission and the user has not disabled location. It is stored rounded (about 1
// km) and replaces the previous one: no history is kept. Responds 204.
export async function putLocation(req, res, next) {
  try {
    const { lat, lng } = parseLocationBody(req.body);
    await User.updateOne({ _id: req.user._id }, { $set: { approxLocation: { lat, lng, updatedAt: new Date() } } });
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
}

// DELETE /users/me/location (#401): the app deletes it when the user disables location. Idempotent. Responds 204.
export async function deleteLocation(req, res, next) {
  try {
    await User.updateOne({ _id: req.user._id }, { $unset: { approxLocation: 1 } });
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
}
