// What only a regulator does: copied codes and lifting recalls.
//
//   GET  /suspensions                  packs suspended because their code was found copied
//   POST /suspensions/:hash/lift       lift one: the holder's pack is the original
//   POST /batches/:id/lift-recall      { reason }  put a recalled batch back on sale
//
// Recalling is in manufacturer.js (POST /batches/:id/recall): a manufacturer
// its own batches, a regulator any. Only a regulator lifts a recall.
// Packs are named by serial hash here: the regulator never needs the serial itself.

import express from 'express';

import { requireRole, requireUser } from '../auth.js';
import { Recall } from '../contracts/registry.js';
import { HttpError } from '../errors.js';
import { liftSuspension, openSuspensions } from '../suspensions.js';
import { body } from './common.js';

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

  router.post('/batches/:id/lift-recall', regulator, body(Recall), async (req, res) => {
    const as = req.user.business;
    const txId = await ledger.submit(as, 'LiftRecall', req.params.id, req.body.reason);
    res.json({ tx_id: txId, batch: await ledger.evaluate(as, 'GetBatch', req.params.id) });
  });

  return router;
}
