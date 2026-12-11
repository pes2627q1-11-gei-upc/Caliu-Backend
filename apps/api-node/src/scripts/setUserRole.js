import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import User, { USER_ROLES } from '../models/User.js';
import { invalid, normalizeEmail } from '../domain/userValidation.js';

// Assigna el rol d'un compte (#321). Ús: npm run users:role -- <email> <user|admin>
// L'API no té cap endpoint per fer-se administrador: el primer s'ha de crear des d'aquí, amb accés a la BD.
export function parseRoleArgs(args) {
  if (args.length !== 2) throw invalid('Ús: npm run users:role -- <email> <user|admin>');
  const [rawEmail, role] = args;
  if (!USER_ROLES.includes(role)) throw invalid(`Rol no vàlid: ${role} (vàlids: ${USER_ROLES.join(', ')})`);
  return { email: normalizeEmail(rawEmail), role };
}

// El canvi s'aplica a la petició següent: requireAdmin llegeix el rol de MongoDB, no del token.
export async function setUserRole({ email, role }) {
  // Es compara amb el rol anterior: modifiedCount no serveix, perquè els timestamps sempre canvien updatedAt.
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
    // Els errors del driver poden dur la URI amb credencials: només es mostren els missatges escrits aquí (400).
    console.error(error.status === 400 ? error.message : `No s'ha pogut canviar el rol (${error.name})`);
    process.exitCode = 1;
  });
}
