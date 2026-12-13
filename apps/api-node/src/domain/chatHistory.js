// Respostes del xatbot a l'historial (#390): què es desa de cada resposta de l'assistent i com es retorna a
// GET /chat/sessions/:id/messages, en el mateix format que POST /chat/messages. Lògica pura (no toca la base de dades).

// Camps de les targetes d'esdeveniments: els mateixos que envia Python a POST /chat/messages (EVENT_FIELDS i
// EVENT_CARD_FIELDS a apps/python-service/app/chatbot/rag.py).
export const CHAT_EVENT_FIELDS = [
  'title', 'description', 'startDate', 'endDate', 'schedule', 'venue', 'address', 'municipality', 'comarca',
  'categories', 'tags', 'price', 'url', 'code', 'location', 'images',
];

// Python en retorna com a molt 3; el límit només evita desar llistes arbitràries si la resposta no és l'esperada.
const MAX_STORED_EVENTS = 10;
const OBJECT_ID = /^[a-f0-9]{24}$/i;

// Ids de les targetes, en l'ordre de la resposta i sense repetits. Les targetes sense un id vàlid no es poden
// reconstruir i no es desen.
function chatEventIds(events) {
  const ids = [];
  for (const event of events) {
    const id = typeof event?.id === 'string' ? event.id.toLowerCase() : null;
    if (id && OBJECT_ID.test(id) && !ids.includes(id)) ids.push(id);
    if (ids.length === MAX_STORED_EVENTS) break;
  }
  return ids;
}

// Camps que es desen amb la resposta de l'assistent. Rep els valors ja validats per a la resposta del POST:
// `events` és una llista, `filters` un objecte o null i `plan` el pla vàlid o null.
export function storedAnswer({ events, filters, plan }) {
  const eventIds = chatEventIds(events);
  return {
    type: plan ? 'plan' : 'text',
    ...(eventIds.length ? { eventIds } : {}),
    ...(filters ? { filters } : {}),
    ...(plan ? { plan } : {}),
  };
}

// Ids de tots els esdeveniments que cal llegir per retornar els missatges.
export function historyEventIds(messages) {
  const ids = messages.flatMap((message) => (message.role === 'assistant' && message.eventIds) || []).map(String);
  return [...new Set(ids)];
}

// Targeta d'un esdeveniment, com les de Python: l'id i els camps que té el document.
function chatEventCard(event) {
  const card = { id: String(event._id) };
  for (const field of CHAT_EVENT_FIELDS) {
    if (event[field] !== undefined) card[field] = event[field];
  }
  return card;
}

// Missatge de l'historial. Els de l'usuari no canvien; els de l'assistent porten també `type`, `events`,
// `filters` i, si és un itinerari, `plan`. Els esdeveniments que ja no existeixen (no són a `eventsById`)
// s'ometen, i els missatges anteriors al #390 es retornen com a text sense esdeveniments ni filtres.
export function toChatMessage(message, eventsById) {
  const { _id, role, content, createdAt } = message;
  const item = { id: String(_id), role, content, createdAt };
  if (role !== 'assistant') return item;
  const isPlan = message.type === 'plan' && Boolean(message.plan);
  return {
    ...item,
    type: isPlan ? 'plan' : 'text',
    events: (message.eventIds ?? [])
      .map((id) => eventsById.get(String(id)))
      .filter(Boolean)
      .map(chatEventCard),
    filters: message.filters ?? null,
    ...(isPlan ? { plan: message.plan } : {}),
  };
}
