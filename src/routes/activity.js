// What happened on the ledger, newest first, for any signed-in business.
//
//   GET /ledger/activity?limit=50&before=<time>
//     -> { ledger, entries: [{ tx_id, block, at, event, summary, actor, actor_name, actor_msp, endorsed_by, valid }] }
//
// Read from ledger_activity, the server's copy of the ledger's events
// (src/hyperledger/blocks.js on Fabric, local-peer.js on the local chain).
// Packs are counted, never listed: the list names no serials.

import express from 'express';

import { requireRole, requireUser } from '../auth.js';
import { HttpError } from '../errors.js';

const MAX = 200;

// A business id -> its name, or the id if it isn't in the directory.
const named = (names, actorId) => {
  const id = actorId?.includes(':') ? actorId.split(':')[1] : actorId;
  return id ? names.get(id) ?? id : 'someone';
};
const packs = (list) => `${list?.length ?? 0} pack${list?.length === 1 ? '' : 's'}`;

// One event, as a sentence about what the business did.
export function describeActivity(event, p, names) {
  switch (event) {
    case 'DrugRegistered': return `registered a drug, GTIN ${p.gtin}`;
    case 'BatchCreated': return `created batch ${p.batchId} (GTIN ${p.gtin})`;
    case 'UnitsCommissioned': return `made ${packs(p.serialHashes)} of batch ${p.batchId}`;
    case 'Shipped': return `shipped ${packs(p.serialHashes)} to ${named(names, p.to)}`;
    case 'Received': return `received ${packs(p.serialHashes)} from ${(p.from ?? []).map((f) => named(names, f)).join(', ') || 'a sender'}`;
    case 'Dispensed': return 'sold a pack';
    case 'Suspended': return `suspended a pack whose code was found copied: ${p.reason}`;
    case 'SuspensionLifted': return 'lifted the suspension of a pack';
    case 'BatchRecalled': return `recalled batch ${p.batchId}: ${p.reason}`;
    default: return event;
  }
}

export function activityRoutes({ db, ledger }) {
  const router = express.Router();
  const staff = [requireUser(db), requireRole('manufacturer', 'distributor', 'pharmacy', 'regulator')];

  router.get('/ledger/activity', staff, async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 50) || 50, MAX);
    const before = req.query.before ? new Date(String(req.query.before)) : null;
    if (before && Number.isNaN(before.getTime())) throw new HttpError(400, 'invalid_request', 'before must be a time');

    const { rows } = await db.query(
      `SELECT tx_id, block_number, recorded_at, event, payload, actor, actor_msp, endorsed_by, valid
         FROM ledger_activity
        WHERE $1::timestamptz IS NULL OR recorded_at < $1
        ORDER BY recorded_at DESC, tx_id
        LIMIT $2`,
      [before, limit],
    );
    const { rows: businesses } = await db.query('SELECT id, name FROM businesses');
    const names = new Map(businesses.map((b) => [b.id, b.name]));

    res.json({
      ledger: ledger.kind,
      entries: rows.map((r) => ({
        tx_id: r.tx_id,
        block: r.block_number === null ? null : Number(r.block_number),
        at: r.recorded_at.toISOString(),
        event: r.event,
        summary: describeActivity(r.event, r.payload, names),
        actor: r.actor,
        actor_name: r.actor ? names.get(r.actor) ?? r.actor : null,
        actor_msp: r.actor_msp,
        endorsed_by: r.endorsed_by,
        valid: r.valid,
      })),
    });
  });

  return router;
}
