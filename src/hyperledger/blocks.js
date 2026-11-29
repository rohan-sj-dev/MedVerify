// Reads Fabric blocks into ledger activity: one entry per MedTrace transaction,
// with who signed it and which organisations' peers endorsed it.
//
//   const stop = await followBlocks({ db, network, log });   // keeps ledger_activity up to date
//   const entries = blockActivity(block, 'medtrace');        // one block, decoded
//
// A block holds transaction envelopes. Each MedTrace transaction carries:
//   the creator: the identity that signed it (its certificate names the business)
//   the endorsements: one signature per peer that ran the chaincode and agreed
//   the chaincode event: what happened (Shipped, BatchRecalled, ...)
// and the block's metadata says, per transaction, whether peers accepted it at validation.

import { common, msp, peer } from '@hyperledger/fabric-protos';

const VALID = 0; // peer.TxValidationCode.VALID

// The business a certificate was issued to: Fabric CA writes the attributes it
// was registered with (medverify.business) into the certificate as JSON.
export function businessOf(certificate) {
  const text = Buffer.from(certificate).toString('latin1');
  const pem = text.match(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/)?.[1];
  const der = pem ? Buffer.from(pem.replace(/\s+/g, ''), 'base64').toString('latin1') : text;
  const attrs = der.match(/\{"attrs":\{[^{}]*\}\}/)?.[0];
  try {
    return attrs ? JSON.parse(attrs).attrs['medverify.business'] ?? null : null;
  } catch {
    return null;
  }
}

const identity = (bytes) => {
  const id = msp.SerializedIdentity.deserializeBinary(bytes);
  return { msp: id.getMspid(), business: businessOf(id.getIdBytes_asU8()) };
};

/** One block -> [{ txId, block, at, event, payload, actor, actorMsp, endorsedBy, valid }] for `chaincode`. */
export function blockActivity(block, chaincode) {
  const number = Number(block.getHeader().getNumber());
  const flags = block.getMetadata()?.getMetadataList_asU8()[common.BlockMetadataIndex.TRANSACTIONS_FILTER] ?? new Uint8Array();
  const entries = [];

  block.getData().getDataList_asU8().forEach((envelopeBytes, index) => {
    const envelope = common.Envelope.deserializeBinary(envelopeBytes);
    const payload = common.Payload.deserializeBinary(envelope.getPayload_asU8());
    const header = payload.getHeader();
    const channelHeader = common.ChannelHeader.deserializeBinary(header.getChannelHeader_asU8());
    if (channelHeader.getType() !== common.HeaderType.ENDORSER_TRANSACTION) return; // channel configuration

    const creator = identity(common.SignatureHeader.deserializeBinary(header.getSignatureHeader_asU8()).getCreator_asU8());
    const transaction = peer.Transaction.deserializeBinary(payload.getData_asU8());

    for (const action of transaction.getActionsList()) {
      const endorsed = peer.ChaincodeActionPayload.deserializeBinary(action.getPayload_asU8()).getAction();
      const response = peer.ProposalResponsePayload.deserializeBinary(endorsed.getProposalResponsePayload_asU8());
      const result = peer.ChaincodeAction.deserializeBinary(response.getExtension_asU8());
      if (result.getChaincodeId()?.getName() !== chaincode) continue; // lifecycle and other chaincodes
      const event = peer.ChaincodeEvent.deserializeBinary(result.getEvents_asU8());
      if (!event.getEventName()) continue;

      let details = {};
      try {
        details = JSON.parse(Buffer.from(event.getPayload_asU8()).toString('utf8'));
      } catch {
        // an event with no readable details is still an event
      }
      entries.push({
        txId: channelHeader.getTxId(),
        block: number,
        at: channelHeader.getTimestamp()?.toDate() ?? null,
        event: event.getEventName(),
        payload: details,
        actor: creator.business,
        actorMsp: creator.msp,
        endorsedBy: [...new Set(endorsed.getEndorsementsList().map((e) => identity(e.getEndorser_asU8()).msp))].sort(),
        valid: (flags[index] ?? VALID) === VALID,
      });
    }
  });
  return entries;
}

export async function saveActivity(db, entries) {
  for (const e of entries) {
    await db.query(
      `INSERT INTO ledger_activity (tx_id, block_number, recorded_at, event, payload, actor, actor_msp, endorsed_by, valid)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (tx_id) DO NOTHING`,
      [e.txId, e.block, e.at ?? new Date(), e.event, JSON.stringify(e.payload), e.actor, e.actorMsp, e.endorsedBy, e.valid],
    );
  }
}

/**
 * Keeps ledger_activity up to date with the ledger: reads every block from
 * the one after the last saved (block 0 the first time), then each new block
 * as it is committed. Reconnects after a failure. Returns stop().
 *
 * @param network  a fabric-gateway Network (client/fabric.ts: network())
 */
export async function followBlocks({ db, network, chaincode = 'medtrace', log = console, retryMs = 5000 }) {
  let stopped = false;
  let events = null;

  async function run() {
    while (!stopped) {
      try {
        const { rows: [last] } = await db.query('SELECT max(block_number) AS n FROM ledger_activity');
        // From the last saved block again: a stop halfway through saving it loses nothing.
        const startBlock = last.n === null ? 0n : BigInt(last.n);
        events = await (await network()).getBlockEvents({ startBlock });
        for await (const block of events) {
          await saveActivity(db, blockActivity(block, chaincode));
        }
      } catch (err) {
        if (stopped) return;
        log.warn?.(`ledger activity: lost the block stream (${err.message}), retrying`);
        await new Promise((resolve) => setTimeout(resolve, retryMs));
      }
    }
  }
  run();
  return () => {
    stopped = true;
    events?.close();
  };
}
