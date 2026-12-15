import mongoose from 'mongoose';
import Event from '../models/Event.js';
import MissatgeXatbot from '../models/MissatgeXatbot.js';
import SessioXatbot, { SESSION_TITLE_LENGTH } from '../models/SessioXatbot.js';
import { proxyToPython } from '../integrations/pythonService.js';
import { httpError } from '../domain/httpError.js';
import { CHAT_EVENT_FIELDS, historyEventIds, storedAnswer, toChatMessage } from '../domain/chatHistory.js';

const MAX_MESSAGE_LENGTH = 500;
const MAX_HISTORY_MESSAGES = 10;
const MAX_HISTORY_MESSAGE_LENGTH = 1000;
// App languages (#147): Python uses it when it cannot detect the message language.
const LOCALES = ['ca', 'es', 'en'];

function validateMessage(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some((key) => !['message', 'sessionId', 'locale'].includes(key))) {
    return { error: 'Cos de la petició no vàlid', code: 'INVALID_BODY' };
  }
  if (typeof body.message !== 'string' || !body.message.trim()) {
    return { error: 'Camp "message" obligatori', code: 'MESSAGE_REQUIRED' };
  }
  const message = body.message.trim();
  if (message.length > MAX_MESSAGE_LENGTH) {
    return { error: `Camp "message" massa llarg (màxim ${MAX_MESSAGE_LENGTH} caràcters)`, code: 'MESSAGE_TOO_LONG' };
  }
  if (body.sessionId !== undefined
    && (typeof body.sessionId !== 'string' || !mongoose.isValidObjectId(body.sessionId))) {
    return { error: 'Camp "sessionId" no vàlid', code: 'INVALID_SESSION_ID' };
  }
  if (body.locale !== undefined && !LOCALES.includes(body.locale)) {
    return { error: `Camp "locale" no vàlid (${LOCALES.join(', ')})`, code: 'INVALID_LOCALE' };
  }
  return { message, sessionId: body.sessionId === undefined ? undefined : String(body.sessionId), locale: body.locale };
}

// "New conversation" (#161, HU #47): creates an empty session. Messages sent to it carry
// no context from previous sessions, which are kept for the history (#48).
export async function createChatSession(req, res, next) {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length) {
    return res.status(400).json({ error: 'Cos de la petició no vàlid', code: 'INVALID_BODY' });
  }
  try {
    const chatSession = await SessioXatbot.create({ userId: req.user._id });
    return res.status(201).json({ sessionId: String(chatSession._id), createdAt: chatSession.createdAt });
  } catch (err) {
    return next(err);
  }
}

// History (#163): the session becomes the most recent one and, if it has none yet, takes the beginning
// of the first message as its title. $literal prevents a message starting with "$" from being read as a field.
// If it fails, the answer is not lost: the messages are already saved and only the order is out of date.
async function touchSession(sessionId, message) {
  const title = Array.from(message).slice(0, SESSION_TITLE_LENGTH).join('').trim();
  try {
    await SessioXatbot.updateOne({ _id: sessionId }, [
      { $set: { lastActivityAt: new Date(), title: { $ifNull: ['$title', { $literal: title }] } } },
    ]);
  } catch {
    console.error('No s’ha pogut actualitzar la sessió de xat');
  }
}

const toSession = ({ _id, title, createdAt, lastActivityAt, updatedAt }) => ({
  id: String(_id),
  title: title ?? null,
  createdAt,
  lastActivityAt: lastActivityAt ?? updatedAt ?? createdAt,
});

// GET /chat/sessions (#163, HU #48): sessions of the authenticated user, from most recent to oldest.
// Includes empty sessions created with POST /chat/sessions (title null), so the app can reopen
// the previous one even if it has no messages.
export async function listChatSessions(req, res, next) {
  try {
    const sessions = await SessioXatbot.find({ userId: req.user._id })
      .sort({ lastActivityAt: -1, _id: -1 })
      .select('title createdAt updatedAt lastActivityAt')
      .lean();
    return res.json({ items: sessions.map(toSession) });
  } catch (err) {
    return next(err);
  }
}

// GET /chat/sessions/:id/messages (#163): messages in chronological order. Another person's session
// responds the same as a nonexistent one (404), without revealing that it exists. Assistant answers carry
// the cards, filters and itinerary like POST /chat/messages (#390), reading the events
// of the whole session with a single query.
export async function listChatMessages(req, res, next) {
  const { id } = req.params;
  if (typeof id !== 'string' || !mongoose.isObjectIdOrHexString(id)) {
    return res.status(400).json({ error: 'Identificador de sessió no vàlid', code: 'INVALID_SESSION_ID' });
  }
  try {
    const sessionId = String(id);
    const chatSession = await SessioXatbot.exists({ _id: sessionId, userId: req.user._id });
    if (!chatSession) return res.status(404).json({ error: 'Sessió de xat no trobada', code: 'SESSION_NOT_FOUND' });
    const messages = await MissatgeXatbot.find({ sessionId })
      .sort({ createdAt: 1, _id: 1 })
      .select('role content createdAt type eventIds filters plan')
      .lean();
    const eventIds = historyEventIds(messages);
    const events = eventIds.length
      ? await Event.find({ _id: { $in: eventIds } }).select(CHAT_EVENT_FIELDS.join(' ')).lean()
      : [];
    const eventsById = new Map(events.map((event) => [String(event._id), event]));
    return res.json({ items: messages.map((message) => toChatMessage(message, eventsById)) });
  } catch (err) {
    return next(err);
  }
}

export async function postChatMessage(req, res, next) {
  const validated = validateMessage(req.body);
  if (validated.error) return res.status(400).json({ error: validated.error, code: validated.code });

  try {
    let chatSession;
    if (validated.sessionId) {
      chatSession = await SessioXatbot.findOne({
        _id: validated.sessionId,
        userId: req.user._id,
      });
      if (!chatSession) return res.status(404).json({ error: 'Sessió de xat no trobada', code: 'SESSION_NOT_FOUND' });
    }

    const history = chatSession
      ? await MissatgeXatbot.find({ sessionId: chatSession._id })
        .sort({ createdAt: -1, _id: -1 })
        .limit(MAX_HISTORY_MESSAGES)
        .lean()
      : [];

    const token = req.get('Authorization')?.replace(/^Bearer\s+/i, '');
    const result = await proxyToPython({
      path: '/chat/messages',
      token,
      body: {
        message: validated.message,
        history: history.slice().reverse().map(({ role, content }) => ({
          role,
          content: content.slice(0, MAX_HISTORY_MESSAGE_LENGTH),
        })),
        ...(validated.locale ? { locale: validated.locale } : {}),
      },
    });
    if (typeof result?.reply !== 'string' || !result.reply.trim()) {
      return next(httpError(502, 'Resposta del servei de xatbot no vàlida', 'CHATBOT_INVALID_RESPONSE'));
    }
    const events = Array.isArray(result.events) ? result.events : [];
    // Interpreted filters (#138): the app shows them under the answer. null if Python sends none.
    const filters = result.filters && typeof result.filters === 'object' && !Array.isArray(result.filters)
      ? result.filters
      : null;
    // "plan" (#140): itinerary of steps for the app widget. If it is not valid, the answer is sent as text.
    const isPlan = result.type === 'plan' && Array.isArray(result.plan?.steps) && result.plan.steps.length > 0;

    // "fallback" (#142): Gemini has not answered and Python gives an alternative answer. It is not saved to
    // the history: if the user sends the message again, it is not duplicated. If it was a new conversation,
    // the session is not created either (it would be left empty in the conversation history) and sessionId is null.
    const isFallback = result.type === 'fallback';
    if (!chatSession && !isFallback) {
      chatSession = await SessioXatbot.create({ userId: req.user._id });
    }
    if (!isFallback) {
      await MissatgeXatbot.create({
        sessionId: chatSession._id,
        role: 'user',
        content: validated.message,
      });
      await MissatgeXatbot.create({
        sessionId: chatSession._id,
        role: 'assistant',
        content: result.reply,
        // #390: the history returns the answer with the same cards, filters and itinerary.
        ...storedAnswer({ events, filters, plan: isPlan ? result.plan : null }),
      });
      await touchSession(chatSession._id, validated.message);
    }

    let type = 'text';
    if (isPlan) type = 'plan';
    else if (isFallback) type = 'fallback';
    return res.status(200).json({
      sessionId: chatSession ? String(chatSession._id) : null,
      type,
      reply: result.reply,
      events,
      filters,
      ...(isPlan ? { plan: result.plan } : {}),
    });
  } catch (err) {
    return next(err);
  }
}
