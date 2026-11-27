// What a regulator does about copied codes.
//
//   GET  /suspensions                 packs suspended because their code was found copied
//   POST /suspensions/:hash/lift      lift one: the holder's pack is the original
//
// Recalls are in manufacturer.js (POST /batches/:id/recall), open to regulators too.
// Packs are named by serial hash here: the regulator never needs the serial itself.

import express from 'express';

import { requireRole, requireUser } from '../auth.js';
import { HttpError } from '../errors.js';
import { liftSuspension, openSuspensions } from '../suspensions.js';

const SERIAL_HASH = /^[0-9a-f]{64}$/;

export function regulatorRoutes({ db, ledger }) {
  const router = express.Router();
  const regulator = [requireUser(db), requireRole('regulator')];

  router.get('/suspensions', regulator, async (req, res) => {
    res.json({ suspensions: await openSuspensions({ db, chain: ledger }, req.user.business) });
  });

  router.post('/suspensions/:hash/lift', regulator, async (req, res) => {
    const hash = req.params.hash;
    if (!SERIAL_HASH.test(hash)) throw new HttpError(400, 'invalid_request', 'not a serial hash');
    const txId = await liftSuspension({ db, chain: ledger }, req.user.business, hash);
    const unit = await ledger.evaluate(req.user.business, 'GetUnit', hash);
    res.json({ tx_id: txId, status: unit.status });
  });

  return router;
}
