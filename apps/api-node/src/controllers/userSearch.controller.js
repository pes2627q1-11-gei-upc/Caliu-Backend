import User, { USERNAME_COLLATION } from '../models/User.js';
import { parseUserSearch } from '../domain/userSearch.js';

// Cerca d'usuaris per username (#355, HU #353). Només DTO públic (RNF-12): id, username i avatar, mai el
// correu ni cap camp intern. L'usuari que cerca no surt als resultats. Ordre alfabètic, igual que el
// perfil públic (col·lació catalana sense distingir majúscules), amb _id per desempatar i paginar estable.
export async function searchUsers(req, res, next) {
  try {
    const { pattern, page, limit, skip } = parseUserSearch(req.query);
    const filter = { _id: { $ne: req.user._id }, username: pattern };
    const [users, total] = await Promise.all([
      User.find(filter).collation(USERNAME_COLLATION).sort({ username: 1, _id: 1 })
        .skip(skip).limit(limit).select('_id username avatarUrl').lean(),
      User.countDocuments(filter),
    ]);
    const items = users.map(({ _id, username, avatarUrl }) => ({
      id: String(_id), username, avatarUrl: avatarUrl ?? null,
    }));
    res.json({ items, page, limit, total });
  } catch (err) {
    next(err);
  }
}
