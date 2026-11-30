// Indexes ledger activity so each business sees only its own part of it
// (routes/activity.js): for every row, the batches it touched and the
// businesses that took part.
//
//   await indexActivity(db);   // indexes the rows not indexed yet, oldest first; cheap when there are none
//
// Most events name packs only by their serial hashes. A pack's batch comes
// from the UnitsCommissioned event that made it, which is always earlier on
// the ledger, so rows are indexed in ledger order. Only events the peers
// accepted (valid) count as making a batch or a pack.

// "Org1MSP:mfr-demo-01" -> "mfr-demo-01"
const business = (id) => (typeof id === 'string' && id ? id.replace(/^[^:]*:/, '') : null);

/** The businesses that took part in one event: who signed it, and who it names. */
export function partiesOf(actor, payload = {}) {
  const from = Array.isArray(payload.from) ? payload.from : [payload.from];
  return [...new Set([actor, payload.to, payload.by, ...from].map(business).filter(Boolean))];
}

const hashesOf = (payload = {}) => [
  ...(Array.isArray(payload.serialHashes) ? payload.serialHashes : []),
  ...(typeof payload.serialHash === 'string' ? [payload.serialHash] : []),
];

// One indexing run at a time per database: two requests at once wait for the same run.
const running = new WeakMap();

export function indexActivity(db) {
  if (!running.has(db)) running.set(db, indexRows(db).finally(() => running.delete(db)));
  return running.get(db);
}

async function indexRows(db) {
  const { rows } = await db.query(
    `SELECT tx_id, event, payload, actor, valid FROM ledger_activity
      WHERE batches IS NULL
      ORDER BY block_number NULLS LAST, recorded_at, tx_id`,
  );
  for (const row of rows) {
    const p = row.payload ?? {};
    if (row.valid && row.event === 'BatchCreated' && p.batchId && row.actor) {
      await db.query('INSERT INTO activity_batches (batch_id, maker) VALUES ($1, $2) ON CONFLICT DO NOTHING', [p.batchId, row.actor]);
    }
    if (row.valid && row.event === 'UnitsCommissioned' && p.batchId) {
      for (const hash of hashesOf(p)) {
        await db.query('INSERT INTO activity_packs (serial_hash, batch_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [hash, p.batchId]);
      }
    }
    const hashes = hashesOf(p);
    const { rows: packs } = hashes.length
      ? await db.query('SELECT DISTINCT batch_id FROM activity_packs WHERE serial_hash = ANY($1)', [hashes])
      : { rows: [] };
    const batches = [...new Set([p.batchId, ...packs.map((r) => r.batch_id)].filter(Boolean))];
    await db.query('UPDATE ledger_activity SET batches = $2, parties = $3 WHERE tx_id = $1', [row.tx_id, batches, partiesOf(row.actor, p)]);
  }
  return rows.length;
}
