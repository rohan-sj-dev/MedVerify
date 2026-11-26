// Gives a business its Fabric identity: registers it with its org's CA
// enrolls it, and stores the certificate and key in the wallet.
//
//   await enrollBusiness('pharm-pune-07', 'pharmacy', 'Org2MSP');
//
// Config (rest is in ../config.ts):
//   ORGn_CA_ADMIN_SECRET   CA admin password per org

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import FabricCAServices from 'fabric-ca-client';
import fabricCommon from 'fabric-common';

import { orgConfig, PRODUCTION, ROOT, WALLET, type OrgConfig, type Role } from '../config.ts';

const { User } = fabricCommon;

export interface Identity {
  id: string;
  role: Role;
  mspId: string;
  certificate: string;
  privateKey: string;
}

const ID = /^[a-z0-9-]{3,40}$/;

const registrars = new Map<string, { ca: FabricCAServices; admin: InstanceType<typeof User> }>();

// Test network default is adminpw, required anywhere else
function adminSecret(org: OrgConfig): string {
  const secret = process.env[org.ca.adminSecretEnv];
  if (secret) return secret;
  if (PRODUCTION) throw new Error(`${org.ca.adminSecretEnv} is not set`);
  return 'adminpw';
}

// CA admin login, once per org
async function registrar(mspId: string, org: OrgConfig) {
  const existing = registrars.get(mspId);
  if (existing) return existing;

  const tlsPath = resolve(ROOT, org.ca.tlsCert);
  if (!existsSync(tlsPath)) throw new Error(`${mspId} CA certificate not found at ${tlsPath}. Is the network up? (npm run hl:up)`);
  const tlsRoot = await readFile(tlsPath, 'utf8');

  const ca = new FabricCAServices(org.ca.url, { trustedRoots: [tlsRoot], verify: true }, org.ca.name);
  const secret = adminSecret(org);
  const enrollment = await ca.enroll({ enrollmentID: 'admin', enrollmentSecret: secret });
  const admin = User.createUser('admin', secret, mspId, enrollment.certificate, enrollment.key.toBytes());

  registrars.set(mspId, { ca, admin });
  return { ca, admin };
}

function walletDir(id: string): string {
  if (!ID.test(id)) throw new Error(`bad business id ${id}`);
  return join(WALLET, id);
}

export function isEnrolled(id: string): boolean {
  return existsSync(join(walletDir(id), 'identity.json'));
}

export async function loadIdentity(id: string): Promise<Identity> {
  if (!isEnrolled(id)) throw new Error(`${id} is not enrolled`);
  return JSON.parse(await readFile(join(walletDir(id), 'identity.json'), 'utf8')) as Identity;
}

// Main: Registers and enrolls a business
export async function enrollBusiness(id: string, role: Role, mspId: string): Promise<Identity> {
  const dir = walletDir(id);
  if (isEnrolled(id)) return loadIdentity(id);

  const org = await orgConfig(mspId);
  if (!org.roles.includes(role)) throw new Error(`${mspId} may not issue the role ${role}`);

  const { ca, admin } = await registrar(mspId, org);

  // A random secret is used once
  const secret = randomBytes(24).toString('base64url');
  const attrs = [
    { name: 'medverify.business', value: id, ecert: true },
    { name: 'medverify.role', value: role, ecert: true },
  ];
  try {
    await ca.register({ enrollmentID: id, enrollmentSecret: secret, role: 'client', affiliation: '', maxEnrollments: 1, attrs }, admin);
  } catch (err) {
    if (!String(err).includes('already registered')) throw err;
    throw new Error(`${id} is already registered with ${org.ca.name} but is not in the wallet`);
  }
  const enrollment = await ca.enroll({ enrollmentID: id, enrollmentSecret: secret });

  const identity: Identity = { id, role, mspId, certificate: enrollment.certificate, privateKey: enrollment.key.toBytes() };

  // Temp folder then rename, so no half written identity
  await mkdir(WALLET, { recursive: true, mode: 0o700 });
  const temp = join(WALLET, `.${id}-${randomBytes(4).toString('hex')}`);
  try {
    await mkdir(temp, { mode: 0o700 });
    await writeFile(join(temp, 'identity.json'), JSON.stringify(identity, null, 2), { mode: 0o600 });
    await rename(temp, dir);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  return identity;
}