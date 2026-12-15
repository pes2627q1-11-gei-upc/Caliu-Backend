import User, { publicUser } from '../models/User.js';
import { validateUsername, validateTags, validatePreferences, validateProximitatKm } from '../domain/userValidation.js';
import { userConflict } from '../domain/userConflict.js';

export function getMe(req, res) {
  res.json(publicUser(req.user));
}

// Same response for GET and PUT. proximitatKm is null if the user has not chosen one (#123).
function preferencesResponse(user) {
  return { tags: user.tags ?? [], preferences: user.preferences, proximitatKm: user.proximitatKm ?? null };
}

export function getPreferences(req, res) {
  res.json(preferencesResponse(req.user));
}

// The identity comes exclusively from the middleware; no internal field is saved.
async function updateOwnUser(req, changes) {
  return User.findOneAndUpdate(
    { _id: req.user._id },
    { $set: changes },
    { new: true, runValidators: true },
  );
}

export async function updateMe(req, res, next) {
  try {
    const username = validateUsername(req.body);
    const user = await updateOwnUser(req, { username });
    if (!user) return res.status(401).json({ error: 'Sessió no vàlida' });
    res.json(publicUser(user));
  } catch (err) {
    next(userConflict(err));
  }
}

export async function replacePreferences(req, res, next) {
  try {
    const changes = { preferences: validatePreferences(req.body) };
    if (req.body.tags !== undefined) changes.tags = validateTags(req.body.tags);
    // If not sent, the radius does not change: saving only the categories must not erase it.
    if (req.body.proximitatKm !== undefined) {
      changes.proximitatKm = validateProximitatKm(req.body.proximitatKm);
    }
    const user = await updateOwnUser(req, changes);
    if (!user) return res.status(401).json({ error: 'Sessió no vàlida' });
    res.json(preferencesResponse(user));
  } catch (err) {
    next(err);
  }
}
