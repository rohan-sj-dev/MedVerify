// Who is in the supply chain, for staff choosing where to ship.
//
//   GET /businesses?role=pharmacy     [{ id, name, role }]
//
// Any signed-in business user may ask. The server's own identity is left out:
// it is not a place stock can go.

import express from 'express';

import { requireRole, requireUser } from '../auth.js';
import { HttpError } from '../errors.js';

const ROLES = ['manufacturer', 'distributor', 'pharmacy', 'regulator'];

export function directoryRoutes({ db }) {
  const router = express.Router();
  const staff = [requireUser(db), requireRole(...ROLES)];

  router.get('/businesses', staff, async (req, res) => {
    const role = req.query.role ?? null;
    if (role !== null && !ROLES.includes(role)) throw new HttpError(400, 'invalid_request', `role must be one of ${ROLES.join(', ')}`);
    const { rows } = await db.query(
      `SELECT id, name, role FROM businesses
        WHERE role <> 'system' AND ($1::text IS NULL OR role = $1)
        ORDER BY role, name`,
      [role],
    );
    res.json({ businesses: rows });
  });

  return router;
}
