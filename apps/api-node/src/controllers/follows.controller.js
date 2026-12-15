import mongoose from 'mongoose';
import Follow from '../models/Follow.js';
import User from '../models/User.js';

export async function validateFollowTarget(req, res, next) {
  try {
    const { id } = req.params;
    if (!mongoose.isObjectIdOrHexString(id)) return res.status(400).json({ error: 'Identificador no vàlid' });
    if (String(req.user._id) === id.toLowerCase()) return res.status(400).json({ error: 'No et pots seguir a tu mateix' });
    if (!await User.exists({ _id: id })) return res.status(404).json({ error: 'Usuari no trobat' });
    next();
  } catch (err) {
    next(err);
  }
}

export async function follow(req, res, next) {
  const relation = { follower: req.user._id, followed: req.params.id };
  try {
    await Follow.updateOne(relation, { $setOnInsert: relation }, { upsert: true });
    res.sendStatus(204);
  } catch (err) {
    if (err.code === 11000 && err.keyPattern?.follower && err.keyPattern?.followed) return res.sendStatus(204);
    next(err);
  }
}

export async function unfollow(req, res, next) {
  try {
    await Follow.deleteOne({ follower: req.user._id, followed: req.params.id });
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
}

// Follower and following lists (#183, HU #62). `by` is the field that identifies the queried user and
// `other`, the user of each list item. Only the id, the username (to open the
// public profile) and the avatar (#370; null if none) are exposed, as in GET /users/search. Relationships
// with accounts that no longer exist or have no username are discarded, so `total` always matches
// the number of items. From most recent follow to oldest.
function listFollows(by, other) {
  return async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!mongoose.isObjectIdOrHexString(id)) return res.status(400).json({ error: 'Identificador no vàlid' });
      if (!await User.exists({ _id: id })) return res.status(404).json({ error: 'Usuari no trobat' });
      const follows = await Follow.find({ [by]: id })
        .sort({ _id: -1 })
        .select(other)
        .populate({ path: other, select: 'username avatarUrl' })
        .lean();
      const items = follows
        .map((relation) => relation[other])
        .filter((user) => typeof user?.username === 'string')
        .map(({ _id, username, avatarUrl }) => ({ id: String(_id), username, avatarUrl: avatarUrl ?? null }));
      return res.json({ items, total: items.length });
    } catch (err) {
      return next(err);
    }
  };
}

export const listFollowers = listFollows('followed', 'follower');
export const listFollowing = listFollows('follower', 'followed');
