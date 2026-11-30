// What happened on the ledger, newest first: each business sees its own part.
//
//   GET /ledger/activity?limit=50&before=<time>&batch=<batch id>
//     -> { ledger, scope, entries: [{ tx_id, block, at, event, summary, batches, actor, actor_name, actor_msp, endorsed_by, valid }] }
//
//   regulator      everything on the ledger
//   manufacturer   the whole history of its own batches: what it did, and what
//                  distributors, pharmacies and the regulator did with them
//   distributor,   the transactions it took part in (it signed them, or it was
//   pharmacy       shipped to or received from), and recalls of batches it handled
//
// batch narrows the list to one batch, within what the business may see.
// Read from ledger_activity, the server's copy of the ledger's events
// (src/hyperledger/blocks.js on Fabric, local-peer.js on the local chain),
// indexed by activity-index.js. Packs are counted, never listed: no serials.

import express from 'express';

import { indexActivity } from '../activity-index.js';
import { requireRole, requireUser } from '../auth.js';
import { HttpError } from '../errors.js';

// What each role may see, as a condition on ledger_activity ($1 is the business).
const SCOPES = {
  regulator: { where: '($1::text IS NULL OR TRUE)', says: 'Everything on the ledger' }, // $1 unused, but typed

  manufacturer: {
    where: `(actor = $1 OR batches && ARRAY(SELECT batch_id FROM activity_batches WHERE maker = $1))`,
    says: 'Your batches, from making to sale',
  },
  distributor: {
    where: `($1 = ANY(parties) OR (event IN ('BatchRecalled', 'RecallLifted') AND batches && ARRAY(
              SELECT DISTINCT unnest(batches) FROM ledger_activity WHERE $1 = ANY(parties))))`,
    says: 'Your shipments and receipts, and recalls of batches you handled',
  },
};
SCOPES.pharmacy = { ...SCOPES.distributor, says: 'Packs you received and sold, and recalls of batches you handled' };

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
    case 'RecallLifted': return `lifted the recall of batch ${p.batchId}: ${p.reason}`;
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
    const batch = req.query.batch ? String(req.query.batch).trim().toUpperCase() : null;
    if (batch !== null && !/^[A-Z0-9][A-Z0-9./-]{0,39}$/.test(batch)) throw new HttpError(400, 'invalid_request', 'batch must be a batch number');
    const scope = SCOPES[req.user.role];

    await indexActivity(db);
    const { rows } = await db.query(
      `SELECT tx_id, block_number, recorded_at, event, payload, batches, actor, actor_msp, endorsed_by, valid
         FROM ledger_activity
        WHERE ${scope.where}
          AND ($2::timestamptz IS NULL OR recorded_at < $2)
          AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM unnest(batches) b WHERE upper(b) = $3))
        ORDER BY recorded_at DESC, tx_id
        LIMIT $4`,
      [req.user.business, before, batch, limit],
    );
    const { rows: businesses } = await db.query('SELECT id, name FROM businesses');
    const names = new Map(businesses.map((b) => [b.id, b.name]));

    res.json({
      ledger: ledger.kind,
      scope: scope.says,
      entries: rows.map((r) => ({
        tx_id: r.tx_id,
        block: r.block_number === null ? null : Number(r.block_number),
        at: r.recorded_at.toISOString(),
        event: r.event,
        summary: describeActivity(r.event, r.payload, names),
        batches: r.batches ?? [],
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
