// What a pharmacy does on the ledger.
//
//   POST /receive        { codes }   accept packs shipped to you
//   POST /dispense       { code }    sell one pack
//   POST /units/lookup   { code }    current state + every hand-over
//
// codes in the body, not the URL (raw serial)

import express from 'express';

import { requireRole, requireUser } from '../auth.js';
import { CodeList, OneCode } from '../contracts/registry.js';
import { hashesOf, namingCodes } from '../packs.js';
import { body } from './common.js';

const businessOf = (actorId) => (actorId ? actorId.split(':')[1] : null);

// ledger unit -> API shape
const unitView = (unit) => ({
  status: unit.status,
  batch_id: unit.batchId,
  owner: businessOf(unit.owner),
  pending_to: businessOf(unit.pendingTo),
  updated_at: unit.updatedAt,
});

export function pharmacyRoutes({ db, ledger, salt }) {
  const router = express.Router();
  const signedIn = requireUser(db);
  const receiver = [signedIn, requireRole('pharmacy', 'distributor')];
  const pharmacy = [signedIn, requireRole('pharmacy')];
  const anyBusiness = [signedIn, requireRole('manufacturer', 'distributor', 'pharmacy', 'regulator')];

  router.post('/receive', receiver, body(CodeList), async (req, res) => {
    const hashes = hashesOf(req.body.codes, salt);
    const txId = await namingCodes(hashes, () => ledger.submit(req.user.business, 'Receive', JSON.stringify(hashes)));
    res.json({ tx_id: txId, count: hashes.length });
  });

  router.post('/dispense', pharmacy, body(OneCode), async (req, res) => {
    const [hash] = hashesOf([req.body.code], salt);
    const as = req.user.business;
    const txId = await namingCodes([hash], () => ledger.submit(as, 'Dispense', hash));
    res.json({ tx_id: txId, unit: unitView(await ledger.evaluate(as, 'GetUnit', hash)) });
  });

  router.post('/units/lookup', anyBusiness, body(OneCode), async (req, res) => {
    const [hash] = hashesOf([req.body.code], salt);
    const as = req.user.business;
    const [unit, versions] = await Promise.all([
      ledger.evaluate(as, 'GetUnit', hash),
      ledger.evaluate(as, 'GetUnitHistory', hash),
    ]);
    res.json({
      unit: unitView(unit),
      history: versions.map((v) => ({ tx_id: v.txId, ...unitView(v.unit) })),
    });
  });

  return router;
}