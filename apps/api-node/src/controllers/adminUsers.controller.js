import User from '../models/User.js';
import { adminUserView, parseAdminUserQuery } from '../domain/adminUsers.js';

// GET /admin/users (#332, HU #237): llistat d'usuaris del panell d'administració, amb cerca per nom o correu i
// l'estat de cadascun (actiu o bloquejat). Dels més nous als més antics. La ruta ja passa per requireAdmin.
const FIELDS = 'username email role block createdAt';

export async function listUsers(req, res, next) {
  try {
    const { filter, page, limit, skip } = parseAdminUserQuery(req.query);
    const [users, total] = await Promise.all([
      User.find(filter).select(FIELDS).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
      User.countDocuments(filter),
    ]);
    res.json({ items: users.map(adminUserView), page, limit, total });
  } catch (err) {
    next(err);
  }
}
