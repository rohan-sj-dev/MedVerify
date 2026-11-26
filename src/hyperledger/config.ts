// Settings for the server's Fabric code, read once from the environment.
//
//   FABRIC_ORGS       orgs file (default: network/orgs.dev.json, the local test network)
//   WALLET_DIR        where business identities are kept (default: wallet/)
//   FABRIC_CHANNEL    channel name (default: medtrace)
//   FABRIC_CHAINCODE  chaincode name (default: medtrace)

import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Role = 'manufacturer' | 'distributor' | 'pharmacy' | 'regulator' | 'system';

export interface OrgConfig {
  roles: Role[];
  ca: { url: string; name: string; tlsCert: string; adminSecretEnv: string };
  peer: { endpoint: string; hostAlias: string; tlsCert: string };
}

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const WALLET = resolve(ROOT, process.env.WALLET_DIR ?? 'wallet');
export const CHANNEL = process.env.FABRIC_CHANNEL ?? 'medtrace';
export const CHAINCODE = process.env.FABRIC_CHAINCODE ?? 'medtrace';
export const PRODUCTION = process.env.NODE_ENV === 'production';

const ORGS_FILE = process.env.FABRIC_ORGS ?? join(ROOT, 'src/hyperledger/network/orgs.dev.json');

let orgs: Record<string, OrgConfig> | null = null;

// Keyed by MSP ID.
export async function loadOrgs(): Promise<Record<string, OrgConfig>> {
  if (!orgs) orgs = JSON.parse(await readFile(ORGS_FILE, 'utf8')) as Record<string, OrgConfig>;
  return orgs;
}

export async function orgConfig(mspId: string): Promise<OrgConfig> {
  const org = (await loadOrgs())[mspId];
  if (!org) throw new Error(`unknown organisation ${mspId}`);
  return org;
}