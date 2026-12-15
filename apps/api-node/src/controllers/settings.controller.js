import User from '../models/User.js';
import { invalid, validateFields } from '../domain/userValidation.js';

import { languages, notificationCategories, settingsOf } from '../domain/settings.js';

export function getSettings(req, res) {
  res.json(settingsOf(req.user));
}

export async function patchSettings(req, res, next) {
  try {
    validateFields(req.body, [...notificationCategories, 'language']);
    const changes = {};
    for (const [key, value] of Object.entries(req.body)) {
      if (key === 'language') {
        if (!languages.includes(value)) throw invalid('Idioma no admès');
      } else if (typeof value !== 'boolean') {
        throw invalid('Preferència de notificació no vàlida');
      }
      changes['settings.' + key] = value;
    }
    if (!Object.keys(changes).length) throw invalid('Cal indicar algun canvi');
    const user = await User.findByIdAndUpdate(req.user._id, { $set: changes }, { new: true, runValidators: true });
    if (!user) return res.sendStatus(401);
    res.json(settingsOf(user));
  } catch (err) {
    next(err);
  }
}
