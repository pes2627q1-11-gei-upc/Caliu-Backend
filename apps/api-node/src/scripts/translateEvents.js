import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { translatePendingEvents, translationOptions } from '../services/eventTranslations.js';
import { createEventTranslator } from '../integrations/eventTranslator.js';

export function parseTranslationArgs(args) {
  const options = {};
  const numeric = { '--batch-size': 'batchSize', '--rpm': 'requestsPerMinute', '--max-requests': 'maxRequests' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dry-run') options.dryRun = true;
    else if (args[i] === '--all') options.all = true;
    else if (numeric[args[i]]) options[numeric[args[i]]] = Number(args[++i]);
    else throw new Error(`Opció no admesa: ${args[i]}`);
  }
  return translationOptions(options);
}

export async function runTranslationCommand(args = process.argv.slice(2), {
  database = mongoose, makeTranslator = createEventTranslator,
  run = translatePendingEvents, env = process.env, output = console.log,
} = {}) {
  const options = parseTranslationArgs(args);
  if (!env.MONGO_URI) throw new Error('Falta MONGO_URI');
  // Without automatically reading .env or calling Gemini during a dry run.
  const translator = options.dryRun ? null : makeTranslator();
  try {
    await database.connect(env.MONGO_URI, { serverSelectionTimeoutMS: 5000 });
    const stats = await run({ collection: database.connection.db.collection('esdeveniments'), translator, ...options });
    output(JSON.stringify(stats));
    return stats;
  } finally {
    await database.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runTranslationCommand().catch((error) => {
    // Network/driver errors may carry credentials: we only expose known codes.
    console.error('Job de traduccions no completat:', error.code === 'MISSING_API_KEY' ? error.code : error.name);
    process.exitCode = 1;
  });
}
