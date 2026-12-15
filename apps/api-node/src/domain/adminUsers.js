import { invalid } from './userValidation.js';
import { parsePositiveInt } from './userSearch.js';

// User list and search for the admin panel (#332, HU #237). Pure logic, no database.
const PARAMS = ['q', 'status', 'role', 'page', 'limit'];
export const USER_STATUSES = Object.freeze(['active', 'blocked']);
const ROLES = ['user', 'admin'];
const MAX_QUERY_LENGTH = 254; // the maximum length of an email
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The value from the constants list, not the one from the query (never an object that MongoDB could read as an
// operator).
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
    // A repeated parameter (?q=a&q=b) arrives as a list and is rejected.
    const q = typeof query.q === 'string' ? query.q.trim().normalize('NFC') : '';
    if (!q || q.length > MAX_QUERY_LENGTH) throw invalid(`"q" ha de tenir entre 1 i ${MAX_QUERY_LENGTH} caràcters`);
    // Partial match on the username or email, case-insensitive.
    const pattern = new RegExp(escapeRegex(q), 'i');
    conditions.push({ $or: [{ username: pattern }, { email: pattern }] });
  }
  const status = pick(USER_STATUSES, query.status, 'status');
  if (status) conditions.push({ block: { $exists: status === 'blocked' } });
  const role = pick(ROLES, query.role, 'role');
  // Old accounts without the role field are normal users.
  if (role) conditions.push({ role: role === 'admin' ? 'admin' : { $ne: 'admin' } });
  const page = query.page === undefined ? 1 : parsePositiveInt(query.page, 'page');
  const limit = Math.min(query.limit === undefined ? DEFAULT_LIMIT : parsePositiveInt(query.limit, 'limit'), MAX_LIMIT);
  const filter = conditions.length ? { $and: conditions } : {};
  return { filter, page, limit, skip: (page - 1) * limit };
}

// A user in the panel list. Only administrators see it: that is why it includes the email (to be able to search
// and identify them), but no credentials or internal fields.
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
