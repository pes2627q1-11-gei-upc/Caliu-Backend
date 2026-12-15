import mongoose from 'mongoose';

const { Schema } = mongoose;

const translatedTextSchema = new Schema({ text: String, sourceHash: String }, { _id: false });
const translatedFieldsSchema = new Schema({
  title: translatedTextSchema,
  description: translatedTextSchema,
  schedule: translatedTextSchema,
}, { _id: false });
const translationsSchema = new Schema({
  ca: translatedFieldsSchema, es: translatedFieldsSchema, en: translatedFieldsSchema,
}, { _id: false });

// Location as a GeoJSON Point. WARNING: the order is [longitude, latitude].
// (In the UML it was a "Ubicació" class belonging to a single Esdeveniment -> here it is embedded.)
const pointSchema = new Schema(
  {
    type: { type: String, enum: ['Point'], required: true },
    coordinates: {
      type: [Number],
      required: true,
      validate: {
        validator: (v) =>
          Array.isArray(v) && v.length === 2 && v[0] >= -180 && v[0] <= 180 && v[1] >= -90 && v[1] <= 90,
        message: 'coordinates ha de ser [longitud, latitud] amb valors vàlids',
      },
    },
  },
  { _id: false },
);

const eventSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, trim: true }, // cultural agenda code
    title: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    // Optional: a document older than this feature is already a candidate for the job.
    sourceLanguage: { type: String, enum: ['ca', 'es', 'en'] },
    sourceHash: String,
    translations: translationsSchema,
    translationJob: new Schema({
      sourceHash: String, errorCode: String, nextAttemptAt: Date,
      attempts: { type: Number, min: 1 }, lastAttemptAt: Date,
      leaseToken: String, leaseUntil: Date,
    }, { _id: false }),

    startDate: { type: Date, required: true },
    endDate: { type: Date }, // if missing, it is set equal to startDate
    schedule: { type: String, default: '' }, // free-text schedule, as it comes from the source

    venue: { type: String, default: '' }, // venue name
    address: { type: String, default: '' },
    municipality: { type: String, default: '' },
    comarca: { type: String, default: '' },
    location: { type: pointSchema, default: undefined }, // optional: there are events without coordinates

    categories: { type: [String], default: [] }, // see domain/eventCategories.js
    tags: { type: [String], default: [] },

    price: { type: Number, min: 0 }, // 0 = free; no value = unknown
    url: { type: String, default: '' },
    images: { type: [String], default: [] },
    email: { type: String, default: '' },
    phone: { type: String, default: '' },

    source: { type: String, default: 'ingest' }, // 'ingest' (real data) or 'seed' (test data)

    // Date on which the daily task (#285, src/jobs/archiveEvents.js) archived it; no value = active.
    // Only api-node manages it: the Atlas trigger does not touch it.
    archivedAt: { type: Date },
  },
  { timestamps: true },
);

// Without `next`: Mongoose 9 no longer passes it to pre hooks; a synchronous function works the same in all versions.
eventSchema.pre('validate', function () {
  if (!this.endDate) this.endDate = this.startDate;
  if (this.startDate && this.endDate < this.startDate) {
    this.invalidate('endDate', 'endDate ha de ser >= startDate');
  }
});

// Indexes: the 2dsphere one is essential for the radius filter and for the < 500 ms NFR.
eventSchema.index({ location: '2dsphere' });
eventSchema.index({ startDate: 1, endDate: 1 });
eventSchema.index({ categories: 1 });

// The ONLY database collection: `esdeveniments`. Filled by the Atlas trigger
// (docs/atlas/daily_agenda_sync.js) with the ingestion fields. The translations job
// keeps sourceLanguage, sourceHash, translations and translationJob separately.
export default mongoose.model('Event', eventSchema, 'esdeveniments');
