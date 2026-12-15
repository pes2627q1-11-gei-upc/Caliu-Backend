import Interaction from '../models/Interaction.js';
import Follow from '../models/Follow.js';
import Event from '../models/Event.js';

// Achievements count from the check-in. The public profile only shows events that have already ended.
// A single count per metric and user. Favorites and follows are the current ones.
export async function achievementProgress(userId) {
  const [attended, favorites, following] = await Promise.all([
    Interaction.distinct('eventId', { userId, type: 'attended' }),
    Interaction.countDocuments({ userId, type: 'favorite' }),
    Follow.countDocuments({ follower: userId }),
  ]);
  const countTagged = (label) => Event.countDocuments({
    _id: { $in: attended }, $or: [{ categories: label }, { tags: label }],
  }).collation({ locale: 'ca', strength: 1 });
  const [museums, fairs] = await Promise.all([
    countTagged({ $in: ['Exposició', 'Exposicions'] }), countTagged({ $in: ['Fira', 'Fires'] }),
  ]);
  return { attended: attended.length, favorites, following, museums, fairs };
}
