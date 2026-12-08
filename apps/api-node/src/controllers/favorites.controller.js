import { toApi } from './events.controller.js';
import mongoose from 'mongoose';
import Event from '../models/Event.js';
import Interaction from '../models/Interaction.js';
import User from '../models/User.js';
import { eventLanguage } from '../domain/eventLanguage.js';

export async function addFavorite(req, res, next) {
  const { eventId } = req.body ?? {};
  if (typeof eventId !== 'string' || !mongoose.isObjectIdOrHexString(eventId)) {
    return res.status(400).json({ error: 'Identificador d’esdeveniment invàlid' });
  }

  try {
    const validatedEventId = String(eventId);
    if (!(await Event.exists({ _id: validatedEventId }))) {
      return res.status(404).json({ error: 'Esdeveniment no trobat' });
    }

    const favorite = { userId: req.user._id, type: 'favorite', eventId: validatedEventId };
    const now = new Date();
    try {
      await Interaction.updateOne(
        favorite,
        { $setOnInsert: { createdAt: now, updatedAt: now, notificacionsActives: true } },
        { upsert: true, timestamps: false },
      );
    } catch (err) {
      // Un altre upsert concurrent pot haver inserit aquest mateix preferit.
      const key = err.keyPattern;
      if (err.code !== 11000 || key?.userId !== 1 || key?.type !== 1 || key?.eventId !== 1) {
        throw err;
      }
    }

    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
}

export async function removeFavorite(req, res, next) {
  const { eventId } = req.params;
  if (typeof eventId !== 'string' || !mongoose.isObjectIdOrHexString(eventId)) {
    return res.status(400).json({ error: 'Identificador d’esdeveniment invàlid' });
  }

  try {
    await Interaction.deleteOne({ userId: req.user._id, type: 'favorite', eventId: String(eventId) });
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
}

// Interaccions de `userId` (per defecte, l'usuari autenticat), de la més recent a la més antiga.
async function listInteractions(req, res, next, type, serialize, userId = req.user._id) {
  try {
    const interactions = await Interaction.find({ userId, type })
      .sort({ createdAt: -1, _id: -1 })
      .populate(type === 'going' ? { path: 'eventId', match: { archivedAt: null } } : 'eventId')
      .lean();
    const items = interactions.filter(({ eventId }) => eventId).map(serialize);
    return res.json({ items });
  } catch (err) {
    return next(err);
  }
}

export function listFavorites(req, res, next) {
  try {
    const language = eventLanguage(req, res);
    return listInteractions(req, res, next, 'favorite', ({ eventId, notificacionsActives }) => ({
      ...toApi(eventId, new Set([String(eventId._id)]), language),
      notificacionsActives: notificacionsActives ?? true,
    }));
  } catch (err) {
    return next(err);
  }
}

// GET /users/{id}/favorites (#371): preferits d'un altre usuari, amb el mateix format que /users/me/favorites
// però sense `notificacionsActives` (les alertes són privades) ni `isFavorite` (que és de qui consulta).
export async function listUserFavorites(req, res, next) {
  try {
    const { id } = req.params;
    if (typeof id !== 'string' || !mongoose.isObjectIdOrHexString(id)) return res.status(400).json({ error: 'Identificador no vàlid' });
    const language = eventLanguage(req, res);
    const userId = String(id);
    if (!await User.exists({ _id: userId })) return res.status(404).json({ error: 'Usuari no trobat' });
    return listInteractions(req, res, next, 'favorite', ({ eventId }) => toApi(eventId, null, language), userId);
  } catch (err) {
    return next(err);
  }
}

export function listActivity(req, res, next) {
  try {
    const language = eventLanguage(req, res);
    return listInteractions(req, res, next, 'attended', ({ _id, eventId, createdAt }) => ({
      id: String(_id),
      event: toApi(eventId, null, language),
      attendedAt: createdAt,
    }));
  } catch (err) {
    return next(err);
  }
}

export async function listAttended(req, res, next) {
  try {
    const language = eventLanguage(req, res);
    const interactions = await Interaction.find({ userId: req.user._id, type: 'attended' })
      .populate({ path: 'eventId', match: { endDate: { $lt: new Date() } } })
      .lean();
    const items = interactions.map(({ eventId }) => eventId)
      .filter(Boolean)
      .sort((a, b) => b.endDate - a.endDate || String(a._id).localeCompare(String(b._id)))
      .map((event) => toApi(event, null, language));
    return res.json({ items });
  } catch (err) {
    return next(err);
  }
}

export async function updateFavoriteAlerts(req, res, next) {
  const { eventId } = req.params;
  const { notificacionsActives } = req.body ?? {};
  if (typeof eventId !== 'string' || !mongoose.isObjectIdOrHexString(eventId)) {
    return res.status(400).json({ error: 'Identificador d’esdeveniment invàlid' });
  }
  if (typeof notificacionsActives !== 'boolean') {
    return res.status(400).json({ error: 'notificacionsActives ha de ser un booleà' });
  }

  try {
    const result = await Interaction.updateOne(
      { userId: req.user._id, type: 'favorite', eventId: String(eventId) },
      { $set: { notificacionsActives } },
    );
    if (result.matchedCount === 0) {
      return res.status(404).json({ error: 'Preferit no trobat' });
    }
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
}

export function listGoing(req, res, next) {
  return listInteractions(req, res, next, 'going', ({ eventId }) => toApi(eventId));
}
