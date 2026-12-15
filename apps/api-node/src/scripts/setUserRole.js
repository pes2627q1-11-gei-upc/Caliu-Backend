import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import User, { USER_ROLES } from '../models/User.js';
import { invalid, normalizeEmail } from '../domain/userValidation.js';

// Sets an account's role (#321). Usage: npm run users:role -- <email> <user|admin>
// The API has no endpoint to become an administrator: the first one must be created from here, with DB access.
export function parseRoleArgs(args) {
  if (args.length !== 2) throw invalid('Ús: npm run users:role -- <email> <user|admin>');
  const [rawEmail, role] = args;
  if (!USER_ROLES.includes(role)) throw invalid(`Rol no vàlid: ${role} (vàlids: ${USER_ROLES.join(', ')})`);
  return { email: normalizeEmail(rawEmail), role };
}

// The change applies on the next request: requireAdmin reads the role from MongoDB, not from the token.
export async function setUserRole({ email, role }) {
  // Compared with the previous role: modifiedCount is no use, because timestamps always change updatedAt.
  const previous = await User.findOneAndUpdate({ email }, { $set: { role } }, { runValidators: true, projection: { role: 1 } })
    .lean();
  if (!previous) throw invalid(`No hi ha cap compte amb el correu ${email}`);
  return { email, role, changed: (previous.role ?? 'user') !== role };
}

export async function runRoleCommand(args = process.argv.slice(2), {
  database = mongoose, env = process.env, output = console.log,
} = {}) {
  const options = parseRoleArgs(args);
  if (!env.MONGO_URI) throw invalid('Falta MONGO_URI');
  try {
    await database.connect(env.MONGO_URI, { serverSelectionTimeoutMS: 5000 });
    const result = await setUserRole(options);
    output(result.changed ? `${result.email} ara té el rol ${result.role}` : `${result.email} ja tenia el rol ${result.role}`);
    return result;
  } finally {
    await database.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runRoleCommand().catch((error) => {
    // Driver errors may carry the URI with credentials: only the messages written here are shown (400).
    console.error(error.status === 400 ? error.message : `No s'ha pogut canviar el rol (${error.name})`);
    process.exitCode = 1;
  });
}
