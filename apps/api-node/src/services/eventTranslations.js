import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { EVENT_LANGUAGES, TRANSLATED_FIELDS, needsTranslation, originalHash, originalTexts, textHash } from '../domain/eventTranslation.js';
import { validateTranslation } from '../integrations/eventTranslator.js';

export const TRANSLATION_DEFAULTS = { batchSize: 25, requestsPerMinute: 2, maxRequests: 10 };
const RETRY_DELAYS_MS = [3600000, 24 * 3600000, 7 * 24 * 3600000];

export function translationOptions(options = {}) {
  const result = { ...TRANSLATION_DEFAULTS, ...options };
  for (const [name, maximum] of [['batchSize', 1000], ['requestsPerMinute', 60], ['maxRequests', 100000]]) {
    if (!Number.isInteger(result[name]) || result[name] < 1 || result[name] > maximum) {
      throw new Error(`${name} ha de ser un enter entre 1 i ${maximum}`);
    }
  }
  return result;
}

// Comparació amb els originals llegits, inclosos camps absents als documents antics.
function snapshotFilter(event) {
  return Object.fromEntries(['_id', ...TRANSLATED_FIELDS].map((field) => [field, event[field] ?? null]));
}

function translatedFields(result, texts) {
  return Object.fromEntries(EVENT_LANGUAGES.filter((lang) => lang !== result.sourceLanguage).map((lang) => [lang,
    Object.fromEntries(TRANSLATED_FIELDS.map((field) => [field, {
      text: result.translations[lang][field], sourceHash: textHash(texts[field]),
    }])),
  ]));
}

// Job diari i backfill comparteixen aquesta funció. No es crida durant la ingesta ni les consultes.
// collection és la col·lecció nativa de MongoDB; s'injecta igual que translator als tests.
export async function translatePendingEvents({
  collection, translator, now = () => new Date(), wait = sleep, ...options
}) {
  const { batchSize, requestsPerMinute, maxRequests, dryRun = false, all = false } = translationOptions(options);
  const stats = { scanned: 0, pending: 0, translated: 0, failed: 0, stale: 0, locked: 0, requests: 0, deferred: 0 };
  const filter = all ? {} : { endDate: { $gte: now() } };
  // Mongo ordena primer els documents sense lastAttemptAt; després, l'intent més antic.
  const cursor = collection.find(filter, {
    projection: { title: 1, description: 1, schedule: 1, sourceLanguage: 1, sourceHash: 1, translations: 1, translationJob: 1 },
  }).sort({ 'translationJob.lastAttemptAt': 1, _id: 1 }).batchSize(batchSize);
  let nextRequestAt = 0;
  try {
    for await (const event of cursor) {
      stats.scanned++;
      if (!needsTranslation(event)) continue;
      stats.pending++;
      const hash = originalHash(event);
      const job = event.translationJob;
      const attempts = job?.sourceHash === hash ? (job.attempts ?? 0) + 1 : 1;
      if (job?.sourceHash === hash && job.nextAttemptAt > now()) { stats.deferred++; continue; }
      if (dryRun) continue;
      if (stats.requests >= maxRequests) break;
      // Separació mínima entre crides, inclosos errors. No hi ha reintents ocults al client.
      await wait(Math.max(0, nextRequestAt - now().getTime()));
      const token = randomUUID();
      const snapshot = snapshotFilter(event);
      const claimed = await collection.updateOne({
        ...snapshot,
        sourceHash: event.sourceHash ?? null,
        translations: event.translations ?? null,
        'translationJob.nextAttemptAt': job?.nextAttemptAt ?? null,
        'translationJob.lastAttemptAt': job?.lastAttemptAt ?? null,
        $or: [{ 'translationJob.leaseUntil': { $exists: false } }, { 'translationJob.leaseUntil': { $lte: now() } }],
      }, {
        $set: {
          'translationJob.leaseToken': token,
          'translationJob.leaseUntil': new Date(now().getTime() + 120_000),
          'translationJob.sourceHash': hash,
          'translationJob.attempts': attempts,
          'translationJob.lastAttemptAt': now(),
        },
        $unset: { 'translationJob.errorCode': '', 'translationJob.nextAttemptAt': '' },
      });
      if (!claimed.matchedCount) { stats.locked++; continue; }
      const owned = { _id: event._id, 'translationJob.leaseToken': token };
      const unchanged = { ...snapshot, ...owned };
      try {
        const texts = originalTexts(event);
        stats.requests++;
        nextRequestAt = now().getTime() + 60_000 / requestsPerMinute;
        let result;
        try {
          result = validateTranslation(await translator.translate(texts), texts);
        } catch (error) {
          const errorCode = ['RATE_LIMIT', 'UNAVAILABLE', 'INVALID_RESPONSE'].includes(error.code) ? error.code : 'UNAVAILABLE';
          await collection.updateOne(unchanged, { $set: {
            'translationJob.sourceHash': hash,
            'translationJob.errorCode': errorCode,
            'translationJob.nextAttemptAt': new Date(now().getTime() + RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length) - 1]),
          } });
          stats.failed++;
          // Quota esgotada: no malgastem la resta de la passada amb més 429.
          if (errorCode === 'RATE_LIMIT') break;
          continue;
        }
        const saved = await collection.updateOne(unchanged, { $set: {
          sourceLanguage: result.sourceLanguage,
          sourceHash: hash,
          translations: translatedFields(result, texts),
        }, $unset: {
          'translationJob.errorCode': '', 'translationJob.nextAttemptAt': '', 'translationJob.sourceHash': '',
          'translationJob.attempts': '', 'translationJob.lastAttemptAt': '',
        } });
        if (saved.matchedCount) stats.translated++;
        else stats.stale++;
      } finally {
        await collection.updateOne(owned, { $unset: { 'translationJob.leaseToken': '', 'translationJob.leaseUntil': '' } });
      }
    }
  } finally {
    await cursor.close();
  }
  return stats;
}
