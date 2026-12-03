import User from '../models/User.js';
import Interaction from '../models/Interaction.js';
import Follow from '../models/Follow.js';
import Session from '../models/Session.js';
import SessioXatbot from '../models/SessioXatbot.js';
import MissatgeXatbot from '../models/MissatgeXatbot.js';
import Warning from '../models/Warning.js';

// Elimina primer les dades dependents. Si falla un pas, el mateix DELETE pot reprendre la neteja.
export async function deleteAccount(req, res, next) {
  try {
    const userId = req.user._id;
    const conversations = await SessioXatbot.distinct('_id', { userId });
    await MissatgeXatbot.deleteMany({ sessionId: { $in: conversations } });
    await SessioXatbot.deleteMany({ userId });
    await Interaction.deleteMany({ userId });
    await Follow.deleteMany({ $or: [{ follower: userId }, { followed: userId }] });
    await Warning.deleteMany({ $or: [{ sender: userId }, { recipient: userId }] });
    await Session.deleteMany({ userId, jti: { $ne: req.authSession.jti } });
    await User.deleteOne({ _id: userId });
    await Session.deleteOne({ userId, jti: req.authSession.jti });
    res.sendStatus(204);
  } catch (err) { next(err); }
}
