import { invalid } from './userValidation.js';
import { parsePositiveInt } from './userSearch.js';

// Llistat i cerca d'usuaris per al panell d'administració (#332, HU #237). Lògica pura, sense base de dades.
const PARAMS = ['q', 'status', 'role', 'page', 'limit'];
export const USER_STATUSES = Object.freeze(['active', 'blocked']);
const ROLES = ['user', 'admin'];
const MAX_QUERY_LENGTH = 254; // la mida màxima d'un correu
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// El valor de la llista de constants, no el de la consulta (mai un objecte que MongoDB pogués llegir com a operador).
function pick(values, value, name) {
  if (value === undefined) return undefined;
  const found = values.find((candidate) => candidate === value);
  if (!found) throw invalid(`Paràmetre "${name}" invàlid (${values.join(', ')})`);
  return found;
}

export function parseAdminUserQuery(query) {
  if (Object.keys(query).some((key) => !PARAMS.includes(key))) throw invalid('Paràmetres no vàlids');
  const conditions = [];
  if (query.q !== undefined) {
    // Un paràmetre repetit (?q=a&q=b) arriba com a llista i es rebutja.
    const q = typeof query.q === 'string' ? query.q.trim().normalize('NFC') : '';
    if (!q || q.length > MAX_QUERY_LENGTH) throw invalid(`"q" ha de tenir entre 1 i ${MAX_QUERY_LENGTH} caràcters`);
    // Coincidència parcial al username o al correu, sense distingir majúscules.
    const pattern = new RegExp(escapeRegex(q), 'i');
    conditions.push({ $or: [{ username: pattern }, { email: pattern }] });
  }
  const status = pick(USER_STATUSES, query.status, 'status');
  if (status) conditions.push({ block: { $exists: status === 'blocked' } });
  const role = pick(ROLES, query.role, 'role');
  // Els comptes antics sense el camp role són usuaris normals.
  if (role) conditions.push({ role: role === 'admin' ? 'admin' : { $ne: 'admin' } });
  const page = query.page === undefined ? 1 : parsePositiveInt(query.page, 'page');
  const limit = Math.min(query.limit === undefined ? DEFAULT_LIMIT : parsePositiveInt(query.limit, 'limit'), MAX_LIMIT);
  const filter = conditions.length ? { $and: conditions } : {};
  return { filter, page, limit, skip: (page - 1) * limit };
}

// Un usuari al llistat del panell. Només el veuen administradors: per això inclou el correu (per poder-lo cercar
// i identificar), però cap credencial ni camp intern.
export function adminUserView(user) {
  return {
    id: String(user._id),
    username: user.username ?? null,
    email: user.email,
    role: user.role === 'admin' ? 'admin' : 'user',
    status: user.block ? 'blocked' : 'active',
    block: user.block
      ? { reason: user.block.reason, at: new Date(user.block.at).toISOString(), by: String(user.block.by) }
      : null,
    createdAt: user.createdAt ? new Date(user.createdAt).toISOString() : null,
  };
}
