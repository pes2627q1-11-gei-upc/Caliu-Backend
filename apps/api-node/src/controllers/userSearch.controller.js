import User, { USERNAME_COLLATION } from '../models/User.js';
import { parseUserSearch } from '../domain/userSearch.js';

// User search by username (#355, HU #353). Only the public DTO (RNF-12): id, username and avatar, never the
// email or any internal field. The searching user is not in the results. Alphabetical order, like the
// public profile (Catalan collation, case-insensitive), with _id as tiebreaker for stable pagination.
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
