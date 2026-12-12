import AccioModeracio from '../models/AccioModeracio.js';

// Cada acció de moderació queda registrada (#324): bloquejar, desbloquejar i enviar avisos (#323).
// Sense transaccions (MongoDB pot ser standalone), l'ordre és: primer el registre i després l'acció. Si l'acció no
// s'aplica (`apply` retorna null o llança), l'entrada s'esborra. Així no hi pot haver mai una acció sense registrar;
// com a molt, si també fallés aquest esborrat, una entrada de més.
async function discard(entry) {
  try {
    await AccioModeracio.deleteOne({ _id: entry._id });
  } catch (err) {
    console.error('Moderació: no s’ha pogut esborrar una entrada del registre d’una acció no aplicada', err.name);
  }
}

export async function withModerationLog({ action, admin, user, reason }, apply) {
  const entry = await AccioModeracio.create({ action, admin, user, reason, at: new Date() });
  let result;
  try {
    result = await apply(entry);
  } catch (err) {
    await discard(entry);
    throw err;
  }
  if (result == null) await discard(entry);
  return result;
}
