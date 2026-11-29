// A stand-in for a Fabric peer: runs the MedTrace chaincode inside this
// server, so its rules can be used and shown without a Fabric network.
//
// A real network needs Docker and several containers per organisation. This
// runs the very same compiled chaincode (chaincode/dist), and gives it what a
// peer gives it: the caller's organisation and certificate attributes, the
// transaction's time, and a ledger to read and write (the chain_writes table,
// which keeps every value ever written, like a peer's block history).
//
// What it does NOT give is what makes Fabric worth having: several
// organisations each holding a copy, endorsement, and ordering. So it is a
// development tool, and the app says "simulated" when the record comes from it.
//
// The returned contracts have the same two methods as a Fabric gateway
// Contract, so the rest of the server cannot tell them apart:
//   await contract.submitTransaction('Ship', hashesJson, to)   // writes
//   await contract.evaluateTransaction('GetUnit', serialHash)  // reads

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const COMPILED = new URL('./chaincode/dist/medtrace.contract.js', import.meta.url);

// The compiled chaincode. Build it once with `npm run build:chaincode`.
function loadChaincode() {
  if (!existsSync(COMPILED)) throw new Error('the chaincode is not built: run `npm run build:chaincode`');
  process.env.CORE_CHAINCODE_LOGGING_LEVEL ??= 'ERROR'; // Fabric's libraries log every decorator otherwise
  const { MedTraceContract } = createRequire(import.meta.url)(COMPILED.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  return new MedTraceContract();
}

const compositeKey = (type, parts) => `\u0000${type}\u0000${parts.join('\u0000')}\u0000`;
// Composite keys hold null characters, which a Postgres text column refuses: store them escaped.
const stored = (key) => JSON.stringify(key);
const bytes = (text) => new TextEncoder().encode(text ?? '');

/**
 * @param db   the PGlite database holding chain_writes
 * @param now  the transaction time; the seed passes an earlier time to date the demo's hand-overs
 */
export function createLocalPeer(db, { now = () => new Date() } = {}) {
  const chaincode = loadChaincode();
  // The chaincode's transactions: its own methods, named in capitals.
  const transactions = new Set(Object.getOwnPropertyNames(Object.getPrototypeOf(chaincode)).filter((n) => /^[A-Z]/.test(n)));
  let queue = Promise.resolve(); // one write at a time, like a peer applying blocks in order

  async function current(key) {
    const { rows } = await db.query('SELECT value FROM chain_writes WHERE key = $1 ORDER BY seq DESC LIMIT 1', [stored(key)]);
    return rows[0]?.value ?? new Uint8Array();
  }

  // Run one transaction as `caller`. Like Fabric, it reads the ledger as it
  // was before the transaction, and its writes land together or not at all.
  async function run(caller, name, args, write) {
    if (!transactions.has(name)) throw new Error(`the chaincode has no transaction ${name}`);
    const txId = randomUUID().replaceAll('-', '');
    const txTime = now();
    const writes = [];
    let event = null; // the chaincode emits one event per transaction
    const attributes = { 'medverify.business': caller.business, 'medverify.role': caller.role };

    const ctx = {
      clientIdentity: {
        getMSPID: () => caller.msp,
        getAttributeValue: (attribute) => attributes[attribute] ?? null,
      },
      stub: {
        getTxID: () => txId,
        getDateTimestamp: () => txTime,
        createCompositeKey: compositeKey,
        getState: current,
        putState: async (key, value) => {
          writes.push([key, value]);
        },
        setEvent: (name, payload) => {
          event = { name, payload };
        },
        getHistoryForKey: async function* (key) {
          const { rows } = await db.query('SELECT tx_id, value, tx_time FROM chain_writes WHERE key = $1 ORDER BY seq DESC', [stored(key)]);
          for (const row of rows) yield { txId: row.tx_id, value: row.value, isDelete: false, timestamp: row.tx_time };
        },
      },
    };

    const result = await chaincode[name](ctx, ...args.map(String));
    if (write && writes.length > 0) {
      await db.transaction(async (tx) => {
        for (const [key, value] of writes) {
          await tx.query('INSERT INTO chain_writes (tx_id, key, value, tx_time) VALUES ($1, $2, $3, $4)', [txId, stored(key), value, txTime]);
        }
        // The app's ledger activity. No blocks, and nobody else to endorse: one machine.
        if (event) {
          await tx.query(
            `INSERT INTO ledger_activity (tx_id, block_number, recorded_at, event, payload, actor, actor_msp, endorsed_by, valid)
             VALUES ($1, NULL, $2, $3, $4, $5, $6, '{}', true)`,
            [txId, txTime, event.name, Buffer.from(event.payload).toString('utf8'), caller.business, caller.msp],
          );
        }
      });
    }
    return { bytes: bytes(result), txId };
  }

  // Writes one at a time, in order. Returns { bytes, txId }.
  const write = (caller, name, args) => {
    const done = queue.then(() => run(caller, name, args, true));
    queue = done.catch(() => {});
    return done;
  };

  // A contract as seen by one organisation's identity, like a gateway connection.
  const contractFor = (caller) => ({
    evaluateTransaction: async (name, ...args) => (await run(caller, name, args, false)).bytes,
    submitTransaction: async (name, ...args) => (await write(caller, name, args)).bytes,
  });

  return {
    contractFor,
    // For src/hyperledger/local-chain.js: a write that also tells its transaction id.
    submitAs: async (caller, name, args) => (await write(caller, name, args)).txId,
    // Reads need no particular role; this identity is only used for them.
    reader: contractFor({ msp: 'Org3MSP', business: 'medverify-server', role: 'system' }),
    // Empty the ledger (the demo seed starts from nothing).
    clear: () => db.query('DELETE FROM chain_writes'),
  };
}
