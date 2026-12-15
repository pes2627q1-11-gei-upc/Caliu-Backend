// Chatbot answers in the history (#390): what is saved from each assistant answer and how it is returned in
// GET /chat/sessions/:id/messages, in the same format as POST /chat/messages. Pure logic (does not touch the database).

// Event card fields: the same ones Python sends in POST /chat/messages (EVENT_FIELDS and
// EVENT_CARD_FIELDS in apps/python-service/app/chatbot/rag.py).
export const CHAT_EVENT_FIELDS = [
  'title', 'description', 'startDate', 'endDate', 'schedule', 'venue', 'address', 'municipality', 'comarca',
  'categories', 'tags', 'price', 'url', 'code', 'location', 'images',
];

// Python returns at most 3; the limit only avoids saving arbitrary lists if the answer is not the expected one.
const MAX_STORED_EVENTS = 10;
const OBJECT_ID = /^[a-f0-9]{24}$/i;

// Card ids, in the answer's order and without repeats. Cards without a valid id cannot be
// rebuilt and are not saved.
function chatEventIds(events) {
  const ids = [];
  for (const event of events) {
    const id = typeof event?.id === 'string' ? event.id.toLowerCase() : null;
    if (id && OBJECT_ID.test(id) && !ids.includes(id)) ids.push(id);
    if (ids.length === MAX_STORED_EVENTS) break;
  }
  return ids;
}

// Fields saved with the assistant answer. Receives the values already validated for the POST response:
// `events` is a list, `filters` an object or null and `plan` the valid plan or null.
export function storedAnswer({ events, filters, plan }) {
  const eventIds = chatEventIds(events);
  return {
    type: plan ? 'plan' : 'text',
    ...(eventIds.length ? { eventIds } : {}),
    ...(filters ? { filters } : {}),
    ...(plan ? { plan } : {}),
  };
}

// Ids of all the events that must be read to return the messages.
export function historyEventIds(messages) {
  const ids = messages.flatMap((message) => (message.role === 'assistant' && message.eventIds) || []).map(String);
  return [...new Set(ids)];
}

// An event card, like Python's: the id and the fields the document has.
function chatEventCard(event) {
  const card = { id: String(event._id) };
  for (const field of CHAT_EVENT_FIELDS) {
    if (event[field] !== undefined) card[field] = event[field];
  }
  return card;
}

// A history message. User messages do not change; assistant ones also carry `type`, `events`,
// `filters` and, if it is an itinerary, `plan`. Events that no longer exist (not in `eventsById`)
// are omitted, and messages older than #390 are returned as text without events or filters.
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
