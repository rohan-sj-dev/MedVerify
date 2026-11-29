// Where the registry lives, chosen by LEDGER. It decides both where staff
// actions are written (the manufacturer and pharmacy routes) and where a
// consumer's scan reads, so a pack registered through the app is the pack
// the scan finds.
//
//   database         (default) the MedVerify database, src/ledger.js. Read
//                    only: staff actions need a chaincode, so those routes are off.
//   local-chaincode  the MedTrace chaincode run inside this server, no Fabric
//                    network (src/hyperledger/local-chain.js): for development
//                    and as a demo fallback
//   fabric           the MedTrace chaincode on a real Hyperledger Fabric network
//                    (src/hyperledger/client/fabric.ts; start it with npm run hl:up)
//
// A chain is { kind, submit(business, name, ...args) -> txId,
// evaluate(business, name, ...args) -> parsed JSON, enroll(id, role, mspId), close() }.
//
// The scan's registry gives every ledger's records in the database's shape,
// so the checks never know which one they read:
//
//   getDrug(gtin) · getBatch(batchId) · getUnit(serialHash)   -> a record, or null
//   getTrail(unit, batch)    -> the pack's journey: [{ step, who, at, tx }], oldest first
//   getCustody(unit, trail)  -> { shop: {lat, lon} | null, arrivedAt: ms | null, soldAt: ms | null } for the copy check
//
// step is MADE, SHIPPED, RECEIVED, AT_PHARMACY, DISPENSED, SUSPENDED,
// REINSTATED or RECALLED. `tx` is the ledger transaction that recorded it
// (null from the database).

import { getBatch, getDrug, getUnit } from './ledger.js';

// ------------------------------------------------------------ the database

export function databaseLedger(db) {
  return {
    kind: 'database',
    getDrug: (gtin) => getDrug(db, gtin),
    getBatch: (batchId) => getBatch(db, batchId),
    getUnit: (serialHash) => getUnit(db, serialHash),

    // The database keeps when the pack was made, each hand-over, and its status now.
    async getTrail(unit, batch) {
      const { rows } = await db.query(
        'SELECT to_org, occurred_at FROM custody_events WHERE serial_hash = $1 ORDER BY occurred_at',
        [unit.serial_hash],
      );
      const trail = [{ step: 'MADE', who: batch.manufacturer_id, at: iso(unit.minted_at), tx: null }];
      const reachedPharmacy = ['AT_PHARMACY', 'DISPENSED', 'SUSPENDED'].includes(unit.status);
      rows.forEach((row, i) => {
        // The last hand-over of a pack now at a pharmacy is its delivery there.
        const step = reachedPharmacy && i === rows.length - 1 ? 'AT_PHARMACY' : 'SHIPPED';
        trail.push({ step, who: row.to_org, at: iso(row.occurred_at), tx: null });
      });
      if (['DISPENSED', 'SUSPENDED'].includes(unit.status)) {
        trail.push({ step: unit.status, who: unit.status === 'DISPENSED' ? rows.at(-1)?.to_org ?? null : null, at: iso(unit.updated_at), tx: null });
      }
      if (batch.status === 'RECALLED') trail.push({ step: 'RECALLED', who: null, at: null, tx: null });
      return trail;
    },

    // Where its pharmacy is, when the pack got there, and when it was sold
    // (a sold pack's last status change is its sale).
    async getCustody(unit) {
      const { rows } = await db.query(
        'SELECT lat, lon, occurred_at FROM custody_events WHERE serial_hash = $1 AND lat IS NOT NULL ORDER BY occurred_at DESC LIMIT 1',
        [unit.serial_hash],
      );
      const delivered = ['AT_PHARMACY', 'DISPENSED'].includes(unit.status);
      return {
        shop: rows[0] ? { lat: rows[0].lat, lon: rows[0].lon } : null,
        arrivedAt: delivered ? rows[0]?.occurred_at?.getTime() ?? null : null,
        soldAt: unit.status === 'DISPENSED' && unit.updated_at ? new Date(unit.updated_at).getTime() : null,
      };
    },
  };
}

const iso = (date) => (date ? new Date(date).toISOString() : null);

// ---------------------------------------------------------- the chaincode

// The chaincode answers "no unit …" for a record it hasn't got, and "bad …"
// for a key that cannot exist (a GTIN with a wrong check digit, say). Both mean
// "not registered". Anything else means the ledger could not be read.
const NOT_THERE = /\bno (drug|batch|unit)\b|\bbad (GTIN|batch id|serial hash)\b|no such unit/i;

/**
 * The scan's registry, read from a chain (see above).
 * @param reader  the business whose identity signs the reads; on Fabric it must be enrolled
 */
export function chaincodeLedger(chain, reader = null) {
  async function read(name, ...args) {
    try {
      return await chain.evaluate(reader, name, ...args);
    } catch (err) {
      if (NOT_THERE.test(errorText(err))) return null;
      throw err;
    }
  }

  return {
    kind: chain.kind,
    async getDrug(gtin) {
      const drug = await read('GetDrug', gtin);
      return drug && {
        gtin: drug.gtin, brand_name: drug.brandName, salt: drug.salt, strength: drug.strength,
        dosage_form: drug.dosageForm, narrow_therapeutic_index: drug.nti,
      };
    },
    async getBatch(batchId) {
      const batch = await read('GetBatch', batchId);
      return batch && {
        batch_id: batch.batchId, gtin: batch.gtin, status: batch.status,
        manufacturer_id: business(batch.manufacturerId), mfg_date: batch.mfgDate, expiry_date: batch.expiryDate,
      };
    },
    // GetUnit already shows a pack of a recalled batch as RECALLED.
    async getUnit(serialHash) {
      const unit = await read('GetUnit', serialHash);
      return unit && { serial_hash: unit.serialHash, batch_id: unit.batchId, status: unit.status, updated_at: unit.updatedAt };
    },

    // Every version of the pack the ledger holds, turned into steps.
    async getTrail(unit, batch) {
      const versions = (await read('GetUnitHistory', unit.serial_hash)) ?? [];
      const trail = versions.map(({ txId, unit: v }, i) => ({ step: stepOf(v, versions[i - 1]?.unit), who: whoOf(v), at: v.updatedAt, tx: txId }));
      if (batch.status === 'RECALLED') trail.push({ step: 'RECALLED', who: null, at: null, tx: null });
      return trail;
    },

    // The ledger records no places, so there is no pharmacy location to compare
    // against; when the pack reached its pharmacy, and when it was sold, are in its history.
    async getCustody(unit, trail) {
      const delivered = ['AT_PHARMACY', 'DISPENSED'].includes(unit.status);
      const arrival = trail.findLast((s) => s.step === 'AT_PHARMACY');
      const sale = trail.findLast((s) => s.step === 'DISPENSED');
      return {
        shop: null,
        arrivedAt: delivered && arrival ? Date.parse(arrival.at) : null,
        soldAt: sale?.at ? Date.parse(sale.at) : null,
      };
    },
  };
}

// The Fabric client puts the chaincode's message in its errors; raw gateway errors carry it in their details.
const errorText = (err) => [err?.message, ...(err?.details ?? []).map((d) => d.message)].join(' ');

// "Org2MSP:pharm-pune-07" -> "pharm-pune-07": the business, as the database names it.
const business = (actorId) => actorId?.split(':')[1] ?? actorId ?? null;

// What changed from the previous version of the pack.
function stepOf(v, before) {
  if (!before) return 'MADE';
  if (before.status === 'SUSPENDED' && v.status !== 'SUSPENDED') return 'REINSTATED';
  if (v.status === 'IN_TRANSIT') return v.pendingTo ? 'SHIPPED' : 'RECEIVED';
  return v.status; // AT_PHARMACY, DISPENSED, SUSPENDED
}

// Who the step is about: where a shipment is going, otherwise who holds the pack.
const whoOf = (v) => business(v.status === 'IN_TRANSIT' && v.pendingTo ? v.pendingTo : v.owner);

// ------------------------------------------------------------ choosing one

// The business whose identity the server's scans read with on Fabric. The demo
// setup enrolls it in Org3, the regulator's organisation, with role system.
export const SERVER_BUSINESS = 'medverify-server';

/**
 * Everything LEDGER names: { kind, registry, chain, close }.
 *   registry  what a scan reads (src/verify.js)
 *   chain     what staff actions write through, or null with LEDGER=database
 */
export async function ledgerFromEnv(db, env = process.env) {
  const kind = env.LEDGER ?? 'database';
  if (kind === 'database') return { kind, registry: databaseLedger(db), chain: null, close: async () => {} };

  let chain;
  if (kind === 'local-chaincode') {
    const { createLocalChain } = await import('./hyperledger/local-chain.js');
    chain = createLocalChain(db);
  } else if (kind === 'fabric') {
    const fabric = await import('./hyperledger/client/fabric.ts');
    const { enrollBusiness } = await import('./hyperledger/network/ca.ts');
    chain = { kind, submit: fabric.submit, evaluate: fabric.evaluate, enroll: enrollBusiness, close: fabric.close };
  } else {
    throw new Error(`LEDGER must be database, local-chaincode or fabric, not ${kind}`);
  }
  const reader = env.LEDGER_READER ?? SERVER_BUSINESS;
  return { kind, registry: chaincodeLedger(chain, kind === 'fabric' ? reader : null), chain, close: () => chain.close() };
}
