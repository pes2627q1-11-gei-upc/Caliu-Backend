import { confirmAccount } from '../services/reauthenticate.js';
import { exclusiveDeletion } from '../services/accountWrites.js';
import User from '../models/User.js';
import Interaction from '../models/Interaction.js';
import Follow from '../models/Follow.js';
import Session from '../models/Session.js';
import SessioXatbot from '../models/SessioXatbot.js';
import MissatgeXatbot from '../models/MissatgeXatbot.js';
import MissatgeEsdeveniment from '../models/MissatgeEsdeveniment.js';
import DeviceToken from '../models/DeviceToken.js';
import EventReminder from '../models/EventReminder.js';
import ChatNotification from '../models/ChatNotification.js';
import { NearbyDigest, NearbyEventNotice } from '../models/NearbyNotification.js';
import ShareLink from '../models/ShareLink.js';
import AccioModeracio from '../models/AccioModeracio.js';
import Warning from '../models/Warning.js';

// The admin client requires string IDs and a reason. Keep the action, date
// and other participant, without retaining a per-account pseudonym.
async function detachModeration(userId) {
  const deleted = '000000000000000000000000';
  const reason = 'Motiu retirat';
  await AccioModeracio.updateMany({ admin: userId }, { $set: { admin: deleted, reason } });
  await AccioModeracio.updateMany({ user: userId }, { $set: { user: deleted, reason } });
  // Removing the administrator must not unblock another account.
  await User.updateMany({ 'block.by': userId }, { $set: { 'block.by': deleted, 'block.reason': reason } });
}

// Elimina primer les dades dependents. Si falla un pas, el mateix DELETE pot reprendre la neteja.
async function removeData(userId) {
  const conversations = await SessioXatbot.distinct('_id', { userId });
  await MissatgeXatbot.deleteMany({ sessionId: { $in: conversations } });
  await SessioXatbot.deleteMany({ userId });
  await MissatgeEsdeveniment.updateMany({ senderId: userId, deletedAt: null },
    { $set: { deletedAt: new Date() }, $unset: { text: 1, senderId: 1 } });
  // Keep the original deletion time of messages removed before account closure.
  await MissatgeEsdeveniment.updateMany({ senderId: userId }, { $unset: { senderId: 1, text: 1 } });
  await DeviceToken.deleteMany({ userId });
  await EventReminder.deleteMany({ userId });
  await ChatNotification.deleteMany({ userId });
  await NearbyDigest.deleteMany({ userId });
  await NearbyEventNotice.deleteMany({ userId });
  await Interaction.deleteMany({ userId });
  await Follow.deleteMany({ $or: [{ follower: userId }, { followed: userId }] });
  await Warning.deleteMany({ recipient: userId });
  await Warning.updateMany({ sender: userId }, { $unset: { sender: 1 } });
  await ShareLink.updateMany({ createdBy: userId }, { $unset: { createdBy: 1 } });
  await detachModeration(userId);
  await Session.deleteMany({ userId });
  await User.deleteOne({ _id: userId });
}

export async function deleteAccount(req, res, next) {
  try {
    const userId = req.user._id;
    if (!await confirmAccount(userId, req.body)) return res.status(403).json({ error: 'Cal tornar a confirmar la identitat' });
    await exclusiveDeletion(userId, () => removeData(userId));
    for (const ws of req.app.locals.realtime?.registry.getSockets(String(userId)) ?? []) {
      ws.close(4004, 'Sessió no vàlida');
    }
    res.sendStatus(204);
  } catch (err) { next(err); }
}
