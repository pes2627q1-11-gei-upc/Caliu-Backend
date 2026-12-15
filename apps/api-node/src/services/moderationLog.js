import AccioModeracio from '../models/AccioModeracio.js';

// Every moderation action is logged (#324): blocking, unblocking and sending warnings (#323).
// Without transactions (MongoDB may be standalone), the order is: first the log and then the action. If the action is
// not applied (`apply` returns null or throws), the entry is deleted. This way there can never be an unlogged action;
// at most, if that deletion also failed, one extra entry.
async function discard(entry) {
  try {
    await AccioModeracio.deleteOne({ _id: entry._id });
  } catch (err) {
    console.error('Moderació: no s’ha pogut esborrar una entrada del registre d’una acció no aplicada', err.name);
  }
}

export async function withModerationLog({ action, admin, user, reason }, apply) {
  const entry = await AccioModeracio.create({ action, admin, user, reason, at: new Date() });
  let result;
  try {
    result = await apply(entry);
  } catch (err) {
    await discard(entry);
    throw err;
  }
  if (result == null) await discard(entry);
  return result;
}
