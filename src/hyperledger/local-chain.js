// The local peer (local-peer.js) behind the same calls as the Fabric client
// (client/fabric.ts), so the manufacturer and pharmacy routes run unchanged
// with LEDGER=local-chaincode:
//
//   const txId = await chain.submit('mfr-demo-01', 'CreateBatch', 'B4471', gtin, '2026-04-30', '2027-12-31');
//   const unit = await chain.evaluate('pharm-pune-07', 'GetUnit', serialHash);
//   await chain.enroll('pharm-pune-07', 'pharmacy', 'Org2MSP');
//
// On Fabric a business signs with the certificate its organisation's CA
// issued (network/ca.ts). Here there is no CA: a business acts as the
// organisation and role recorded for it in the businesses table, which only
// the admin can fill. Errors are FabricErrors, as from the real client.

import { FabricError } from './client/fabric.ts';
import { loadOrgs } from './config.ts';
import { createLocalPeer } from './local-peer.js';

// The chaincode's "no unit …" means not found; any other refusal is a broken rule.
function asFabricError(err) {
  if (err instanceof FabricError) return err;
  if (/^the chaincode has no transaction/.test(err.message)) return new FabricError(500, 'ledger error', err);
  return new FabricError(/^no (drug|batch|unit) /.test(err.message) ? 404 : 422, err.message, err);
}

export function createLocalChain(db, options) {
  const peer = createLocalPeer(db, options);

  async function caller(business) {
    const { rows } = await db.query('SELECT role, msp_id FROM businesses WHERE id = $1', [business]);
    if (!rows[0]) throw new FabricError(500, `${business} has no Fabric identity`);
    return { msp: rows[0].msp_id, business, role: rows[0].role };
  }

  return {
    kind: 'local-chaincode',
    peer,

    async submit(business, name, ...args) {
      const as = await caller(business);
      try {
        return await peer.submitAs(as, name, args);
      } catch (err) {
        throw asFabricError(err);
      }
    },

    // Reads check no identity, so `business` may be null (the server's own scans).
    async evaluate(business, name, ...args) {
      const contract = business ? peer.contractFor(await caller(business)) : peer.reader;
      try {
        return JSON.parse(new TextDecoder().decode(await contract.evaluateTransaction(name, ...args)));
      } catch (err) {
        throw asFabricError(err);
      }
    },

    // The CA's one check, kept: an organisation may only issue its own roles.
    async enroll(id, role, mspId) {
      const org = (await loadOrgs())[mspId];
      if (!org) throw new Error(`unknown organisation ${mspId}`);
      if (!org.roles.includes(role)) throw new Error(`${mspId} may not issue the role ${role}`);
      return { id, role, mspId };
    },

    close: async () => {},
  };
}
