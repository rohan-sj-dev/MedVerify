// What a manufacturer does on the ledger.
//
//   POST /drugs               { gtin, brand_name, salt, strength, dosage_form, nti }
//   POST /batches             { batch_id, gtin, mfg_date, expiry_date }
//   POST /batches/:id/units   { count }         -> labels to print, shown only this once
//   POST /shipments           { to, codes }     codes: the scanned packs being sent
//   POST /batches/:id/recall  { reason }        own batch, or a regulator
//   GET  /drugs/:gtin
//   GET  /batches/:id
//
// Every write is signed on the ledger as the user's business, and the chaincode
// checks it again: these routes can't do anything the business itself couldn't.

import express from 'express';

import { requireRole, requireUser } from '../auth.js';
import { NewBatch, NewDrug, NewUnits, Recall, Shipment } from '../contracts/registry.js';
import { HttpError } from '../errors.js';
import { hashOfSerial, hashesOf, namingCodes, newSerial, packLabel } from '../packs.js';
import { body } from './common.js';

const RECEIVERS = ['distributor', 'pharmacy'];

async function receiver(db, id) {
  const { rows } = await db.query('SELECT role, msp_id FROM businesses WHERE id = $1', [id]);
  if (!rows[0]) throw new HttpError(404, 'not_found', `no business ${id}`);
  if (!RECEIVERS.includes(rows[0].role)) throw new HttpError(422, 'rejected', `${id} is a ${rows[0].role} and can't receive stock`);
  return `${rows[0].msp_id}:${id}`;
}

// `ledger` is { submit, evaluate } from hyperledger/client/fabric.ts
export function manufacturerRoutes({ db, ledger, salt }) {
  const router = express.Router();
  const signedIn = requireUser(db);
  const maker = [signedIn, requireRole('manufacturer')];
  const sender = [signedIn, requireRole('manufacturer', 'distributor')];
  const anyBusiness = [signedIn, requireRole('manufacturer', 'distributor', 'pharmacy', 'regulator')];

  router.post('/drugs', maker, body(NewDrug), async (req, res) => {
    const d = req.body;
    const as = req.user.business;
    const txId = await ledger.submit(as, 'RegisterDrug', d.gtin, d.brand_name, d.salt, d.strength, d.dosage_form, String(d.nti));
    res.status(201).json({ tx_id: txId, drug: await ledger.evaluate(as, 'GetDrug', d.gtin) });
  });

  router.post('/batches', maker, body(NewBatch), async (req, res) => {
    const b = req.body;
    const as = req.user.business;
    const txId = await ledger.submit(as, 'CreateBatch', b.batch_id, b.gtin, b.mfg_date, b.expiry_date);
    res.status(201).json({ tx_id: txId, batch: await ledger.evaluate(as, 'GetBatch', b.batch_id) });
  });

  // New packs: random serials, their hashes on the ledger, labels back to print
  // The serials are not stored anywhere, so this answer is the only copy
  router.post('/batches/:id/units', maker, body(NewUnits), async (req, res) => {
    const as = req.user.business;
    const batch = await ledger.evaluate(as, 'GetBatch', req.params.id);
    const units = Array.from({ length: req.body.count }, () => packLabel(batch, newSerial()));
    const hashes = units.map((unit) => hashOfSerial(unit.serial, salt));

    const txId = await ledger.submit(as, 'CommissionUnits', batch.batchId, JSON.stringify(hashes));
    res.set('Cache-Control', 'no-store'); // raw serials: never cached on the way
    res.status(201).json({ tx_id: txId, batch_id: batch.batchId, units });
  });

  router.post('/shipments', sender, body(Shipment), async (req, res) => {
    const to = await receiver(db, req.body.to);
    const hashes = hashesOf(req.body.codes, salt);
    const txId = await namingCodes(hashes, () => ledger.submit(req.user.business, 'Ship', JSON.stringify(hashes), to));
    res.status(201).json({ tx_id: txId, to: req.body.to, count: hashes.length });
  });

  router.post('/batches/:id/recall', [signedIn, requireRole('manufacturer', 'regulator')], body(Recall), async (req, res) => {
    const as = req.user.business;
    const txId = await ledger.submit(as, 'RecallBatch', req.params.id, req.body.reason);
    res.json({ tx_id: txId, batch: await ledger.evaluate(as, 'GetBatch', req.params.id) });
  });

  router.get('/drugs/:gtin', anyBusiness, async (req, res) => {
    res.json(await ledger.evaluate(req.user.business, 'GetDrug', req.params.gtin));
  });

  router.get('/batches/:id', anyBusiness, async (req, res) => {
    res.json(await ledger.evaluate(req.user.business, 'GetBatch', req.params.id));
  });

  return router;
}