import mongoose from 'mongoose';
import { normalizeUsername } from '../domain/userValidation.js';
import { MAX_REASON_LENGTH } from '../domain/moderation.js';

export const USERNAME_COLLATION = { locale: 'ca', strength: 2, normalization: true };
// Roles (#321): only administrators can use the moderation endpoints (/admin).
export const USER_ROLES = Object.freeze(['user', 'admin']);

const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 254 },
    terms: { version: String, acceptedAt: Date },
    avatarUrl: String,
    avatarVersion: { type: String, select: false },
    avatarBytes: { type: Buffer, select: false },
    resetDigest: { type: String, select: false },
    resetExpiresAt: { type: Date, select: false },
    googleSubject: { type: String, unique: true, sparse: true },
    displayName: String,
    passwordHash: { type: String, required() { return !this.googleSubject; }, select: false },
    sessionVersion: { type: Number, default: 0 },
    // Old accounts do not have the field: they count as 'user' (see isAdmin).
    role: { type: String, enum: USER_ROLES, default: 'user' },
    // Block (#322). It only exists while the account is blocked: unblocking deletes it.
    block: {
      type: new mongoose.Schema({
        reason: { type: String, required: true, trim: true, minlength: 1, maxlength: MAX_REASON_LENGTH },
        at: { type: Date, required: true },
        by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
      }, { _id: false }),
      default: undefined,
    },
    username: {
      type: String,
      required: true,
      validate: {
        validator(value) {
          try { return normalizeUsername(value) === value; } catch { return false; }
        },
        message: 'username no vàlid o no normalitzat',
      },
    },
    settings: { nearbyEvents: Boolean, chatMessages: Boolean, eventReminders: Boolean, language: { type: String, enum: ['ca', 'es', 'en'] } },
    preferences: { type: [String], default: [] },
    tags: { type: [String], default: [] },
    // Activity radius in km (#123). No value if the user has not chosen one.
    proximitatKm: { type: Number, min: 0.1, max: 500 },
    // Approximate location (rounded to about 1 km) for nearby event notifications (#401). Only while the app
    // has permission and the user has not disabled location. It never appears in the API (select: false).
    approxLocation: {
      type: new mongoose.Schema({
        lat: { type: Number, required: true, min: -90, max: 90 },
        lng: { type: Number, required: true, min: -180, max: 180 },
        updatedAt: { type: Date, required: true },
      }, { _id: false }),
      default: undefined,
      select: false,
    },
  },
  // Indexes are created explicitly after the old data audit.
  { timestamps: true, autoIndex: false },
);

userSchema.index({ resetDigest: 1 }, { partialFilterExpression: { resetDigest: { $type: "string" } } });

userSchema.index({ username: 1 }, {
  name: 'username_unique_ci', unique: true, collation: USERNAME_COLLATION,
  // Only old accounts may have a null/missing username, until their PATCH.
  partialFilterExpression: { username: { $type: 'string' } },
});

// Explicit list: no internal field or credential can leave through the API.
export function publicUser(user) {
  return {
    id: String(user._id),
    ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
    email: user.email,
    username: user.username ?? null,
    preferences: [...user.preferences],
    role: isAdmin(user) ? 'admin' : 'user',
  };
}

// Only an exact 'admin' grants permissions: a missing field or any other value is a normal user.
export function isAdmin(user) {
  return user?.role === 'admin';
}

export default mongoose.model('User', userSchema);
