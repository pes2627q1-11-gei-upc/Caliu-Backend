import mongoose from 'mongoose';
import { MAX_SHARE_EVENTS, SHARE_CODE_PATTERN } from '../domain/shareLink.js';

const { Schema } = mongoose;

// Shared link of an event list (#341, HU 238). It only stores the public code and the identifiers
// of the events, in the chosen order: the title, dates and the rest are read from the event when querying
// the link, so a deleted or past event is shown as such.
// `createdBy` is internal (abuse control): it never leaves through the public endpoint (RNF-12). It is optional so a
// future account deletion can remove it without invalidating the link.
const shareLinkSchema = new Schema(
  {
    code: {
      type: String,
      required: true,
      match: SHARE_CODE_PATTERN,
    },
    eventIds: {
      type: [{ type: Schema.Types.ObjectId, ref: 'Event' }],
      validate: {
        validator: (ids) => ids.length >= 1 && ids.length <= MAX_SHARE_EVENTS,
        message: `Un enllaç ha de tenir entre 1 i ${MAX_SHARE_EVENTS} esdeveniments`,
      },
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

// The unique index guarantees that two links do not share a code: if the random code already exists,
// another one is generated (see services/shareLinks.js).
shareLinkSchema.index({ code: 1 }, { unique: true });

export default mongoose.model('ShareLink', shareLinkSchema, 'enllacosCompartits');
