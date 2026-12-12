// L'API i el registre WebSocket s'executen en una única instància. Esperem les
// escriptures del compte (també les d'un altre usuari que el tenen com a destinatari).
const active = new Map();
const deleting = new Set();

export function isAccountDeleting(userId) {
  return deleting.has(String(userId));
}

export async function accountWrite(ids, operation) {
  const keys = [...new Set(ids.map(String))];
  if (keys.some(key => deleting.has(key))) {
    throw Object.assign(new Error('El compte s’està eliminant'), { status: 409 });
  }
  const task = Promise.resolve().then(operation);
  for (const key of keys) {
    if (!active.has(key)) active.set(key, new Set());
    active.get(key).add(task);
  }
  try {
    return await task;
  } finally {
    for (const key of keys) {
      const tasks = active.get(key);
      tasks.delete(task);
      if (!tasks.size) active.delete(key);
    }
  }
}

export function writesAccount(handler, includeTarget = false) {
  return (req, res, next) => {
    const ids = [req.user._id];
    if (includeTarget) ids.push(req.params.id.toLowerCase());
    return accountWrite(ids, () => handler(req, res, next)).catch(next);
  };
}

export async function exclusiveDeletion(userId, operation) {
  const key = String(userId);
  if (deleting.has(key)) throw Object.assign(new Error('Esborrat en curs'), { status: 409 });
  deleting.add(key);
  try {
    await Promise.allSettled(active.get(key) ?? []);
    const result = await operation();
    // Una petició que ja havia autenticat l'usuari pot arribar tard al controlador.
    // El TTL màxim de sessió és de 24 h. Mongo rebutja les autenticacions posteriors.
    setTimeout(() => deleting.delete(key), 86400_000).unref();
    return result;
  } catch (error) {
    deleting.delete(key);
    throw error;
  }
}
