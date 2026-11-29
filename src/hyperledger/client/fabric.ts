// Server's connection to the MedTrace chaincode.
//
//   const txId = await submit('mfr-demo-01', 'CreateBatch', 'B4471', gtin, '2026-04-30', '2027-12-31');
//   const unit = await evaluate('anomaly-agent', 'GetUnit', serialHash);
//   await close();
//
// Each call is signed with that business's own key. One gRPC connection per org

import { createPrivateKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import * as grpc from '@grpc/grpc-js';
import { connect, GatewayError, hash, signers, type Contract, type Gateway } from '@hyperledger/fabric-gateway';

import { CHAINCODE, CHANNEL, orgConfig, ROOT } from '../config.ts';
import { isEnrolled, loadIdentity } from '../network/ca.ts';

// Error with an HTTP status and a message safe to show
export class FabricError extends Error {
  status: number;

  constructor(status: number, message: string, cause?: unknown) {
    super(message, { cause });
    this.status = status;
  }
}

// MVCC_READ_CONFLICT, PHANTOM_READ_CONFLICT: retried
const CONFLICTS = [11, 12];
const ATTEMPTS = 3;

const clients = new Map<string, Promise<grpc.Client>>(); // by MSP ID
const gateways = new Map<string, Promise<{ gateway: Gateway; contract: Contract }>>(); // by business id

//calls

// Write, returns the transaction id once committed
export async function submit(business: string, name: string, ...args: string[]): Promise<string> {
  const { contract } = await connection(business);

  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const { txId, status } = await send(contract, name, args);
    if (status.successful) return txId;
    if (!CONFLICTS.includes(status.code)) {
      throw new FabricError(409, `transaction ${txId} was not committed (validation code ${status.code})`);
    }
  }
  throw new FabricError(409, 'the same records were changed at the same time, try again');
}

// Read, nothing is recorded
export async function evaluate<T>(business: string, name: string, ...args: string[]): Promise<T> {
  const { contract } = await connection(business);
  try {
    const bytes = await contract.evaluateTransaction(name, ...args);
    return JSON.parse(Buffer.from(bytes).toString()) as T;
  } catch (err) {
    throw toFabricError(err);
  }
}

async function send(contract: Contract, name: string, args: string[]) {
  try {
    const tx = await contract.submitAsync(name, { arguments: args });
    return { txId: tx.getTransactionId(), status: await tx.getStatus() };
  } catch (err) {
    throw toFabricError(err);
  }
}

// The channel itself, to read its blocks (../blocks.js), connected as `business`
export async function network(business: string) {
  const { gateway } = await connection(business);
  return gateway.getNetwork(CHANNEL);
}

export async function close(): Promise<void> {
  for (const pending of gateways.values()) (await pending).gateway.close();
  for (const pending of clients.values()) (await pending).close();
  gateways.clear();
  clients.clear();
}

//connections

// Cached as promises, so parallel requests open only one connection
function connection(business: string) {
  let pending = gateways.get(business);
  if (!pending) {
    pending = openGateway(business);
    gateways.set(business, pending);
    pending.catch(() => gateways.delete(business)); // retry on next call
  }
  return pending;
}

async function openGateway(business: string) {
  if (!isEnrolled(business)) throw new FabricError(500, `${business} has no Fabric identity`);
  const identity = await loadIdentity(business);
  const gateway = connect({
    client: await peerClient(identity.mspId),
    identity: { mspId: identity.mspId, credentials: Buffer.from(identity.certificate) },
    signer: signers.newPrivateKeySigner(createPrivateKey(identity.privateKey)),
    hash: hash.sha256,
    // Time limits, so a stuck peer never hangs a request
    evaluateOptions: () => ({ deadline: Date.now() + 5_000 }),
    endorseOptions: () => ({ deadline: Date.now() + 15_000 }),
    submitOptions: () => ({ deadline: Date.now() + 5_000 }),
    commitStatusOptions: () => ({ deadline: Date.now() + 60_000 }),
  });
  const contract = gateway.getNetwork(CHANNEL).getContract(CHAINCODE);
  return { gateway, contract };
}

function peerClient(mspId: string): Promise<grpc.Client> {
  let pending = clients.get(mspId);
  if (!pending) {
    pending = openPeerClient(mspId);
    clients.set(mspId, pending);
    pending.catch(() => clients.delete(mspId));
  }
  return pending;
}

async function openPeerClient(mspId: string): Promise<grpc.Client> {
  const { peer } = await orgConfig(mspId);
  const tlsRoot = await readFile(resolve(ROOT, peer.tlsCert));
  return new grpc.Client(peer.endpoint, grpc.credentials.createSsl(tlsRoot), {
    'grpc.ssl_target_name_override': peer.hostAlias,
  });
}

//errors

// example - "... chaincode response 500, no unit ab12..."
const CHAINCODE_MESSAGE = /chaincode response \d+, (.*)$/s;

// Chaincode rule -> 422 (404 for "no drug/batch/unit"), peer down -> 503, else 500
function toFabricError(err: unknown): FabricError {
  if (err instanceof FabricError) return err;
  if (!(err instanceof GatewayError)) return new FabricError(500, 'ledger error', err);

  for (const text of [...err.details.map((d) => d.message), err.message]) {
    const match = CHAINCODE_MESSAGE.exec(text);
    if (match) {
      const message = match[1];
      return new FabricError(/^no (drug|batch|unit) /.test(message) ? 404 : 422, message, err);
    }
  }
  if (err.code === grpc.status.UNAVAILABLE || err.code === grpc.status.DEADLINE_EXCEEDED) {
    return new FabricError(503, 'ledger unavailable, try again', err);
  }
  return new FabricError(500, 'ledger error', err);
}