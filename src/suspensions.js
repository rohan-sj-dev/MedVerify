// When the copy check finds a code copied, the server suspends that pack on
// the ledger, signed as its own identity (medverify-server, role system). A
// regulator reviews it and lifts the suspension, or leaves it.
//
//   const suspend = suspender({ db, chain });   // given to createVerifier as onCopied
//   await liftSuspension({ db, chain }, 'regulator-demo', serialHash);
//
// The chaincode only lets a pack at a pharmacy, or sold, be suspended: a pack
// still in the supply chain is checked there, by its two-step hand-overs.

import { SERVER_BUSINESS } from './ledgers.js';

const SUSPENDABLE = ['AT_PHARMACY', 'DISPENSED'];
const REASON_LENGTH = 200; // the chaincode's limit

/**
 * Returns onCopied({ hash, unit, batchId, reason }) for src/verify.js. It runs
 * after the person has their answer, so a slow ledger never slows a scan.
 */
export function suspender({ db, chain, log = console }) {
  return async ({ hash, unit, batchId, reason }) => {
    if (!SUSPENDABLE.includes(unit.status)) return null;
    const { rows } = await db.query('SELECT 1 FROM suspensions WHERE serial_hash = $1 AND lifted_at IS NULL', [hash]);
    if (rows.length > 0) return null; // already suspended

    const why = reason.slice(0, REASON_LENGTH);
    try {
      const txId = await chain.submit(SERVER_BUSINESS, 'Suspend', hash, why);
      await db.query(
        'INSERT INTO suspensions (serial_hash, batch_id, reason, tx_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
        [hash, batchId, why, txId],
      );
      return txId;
    } catch (err) {
      log.error(`could not suspend a copied code on the ledger: ${err.message}`);
      return null;
    }
  };
}

// Suspensions not yet lifted, newest first, each with the pack's status on the ledger now.
export async function openSuspensions({ db, chain }, regulator) {
  const { rows } = await db.query(
    `SELECT serial_hash, batch_id, reason, tx_id, suspended_at FROM suspensions
      WHERE lifted_at IS NULL ORDER BY suspended_at DESC LIMIT 200`,
  );
  return Promise.all(rows.map(async (row) => {
    const unit = await chain.evaluate(regulator, 'GetUnit', row.serial_hash).catch(() => null);
    return { ...row, suspended_at: row.suspended_at.toISOString(), status: unit?.status ?? null };
  }));
}

// The regulator lifts a suspension: on the ledger first, then in the list.
// The copy check then starts afresh from this moment (src/anomaly.js).
export async function liftSuspension({ db, chain }, regulator, hash) {
  const txId = await chain.submit(regulator, 'LiftSuspension', hash);
  await db.query(
    'UPDATE suspensions SET lifted_at = now(), lifted_by = $2, lift_tx_id = $3 WHERE serial_hash = $1 AND lifted_at IS NULL',
    [hash, regulator, txId],
  );
  return txId;
}
