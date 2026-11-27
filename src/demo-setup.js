// Sets up the people of the demo: an admin, the five businesses of the
// supply chain with their ledger identities, and a login for the staff of each.
//
//   npm run demo:setup        (stop the server first: two programs can't share the database)
//
// Uses the ledger LEDGER names. With LEDGER=fabric the network must be up
// (npm run hl:up): each business is enrolled with its organisation's CA.
// Safe to run again: whatever exists is kept, and a business whose ledger
// identity was lost (after hl:down) is enrolled again.
//
// Every login gets the same demo password, DEMO_PASSWORD (default below).
// Demo only: it refuses to run with NODE_ENV=production.

import { createBusiness, createUser, upsertAdmin } from './auth.js';
import { openDatabase } from './db.js';
import { SERVER_BUSINESS, ledgerFromEnv } from './ledgers.js';

export const DEMO_PASSWORD = 'medverify-demo';

// [business id, name, role, organisation, staff username]. The ids match the
// demo seed (src/seed.js), so its packs and these businesses line up.
export const DEMO_BUSINESSES = [
  ['mfr-demo-01', 'Demo Pharma Ltd', 'manufacturer', 'Org1MSP', 'maker'],
  ['dist-pune-01', 'Pune Medical Distributors', 'distributor', 'Org1MSP', 'depot'],
  ['pharm-pune-07', 'Kothrud Pharmacy', 'pharmacy', 'Org2MSP', 'chemist'],
  ['regulator-demo', 'Demo Drug Controller', 'regulator', 'Org3MSP', 'inspector'],
  // The server's own identity: it reads scans with it on Fabric and will flag
  // copied codes with it. Nobody logs in as it.
  [SERVER_BUSINESS, 'MedVerify server', 'system', 'Org3MSP', null],
];

/**
 * @param chain   { enroll(id, role, mspId) } from src/ledgers.js
 * @returns       what it did, line by line, for the person running it
 */
export async function setupDemo(db, chain, { password = DEMO_PASSWORD } = {}) {
  const done = [];

  await upsertAdmin(db, 'admin', password);
  done.push('admin: ready');

  for (const [id, name, role, msp_id, username] of DEMO_BUSINESSES) {
    const { rows } = await db.query('SELECT 1 FROM businesses WHERE id = $1', [id]);
    if (rows.length === 0) {
      await createBusiness(db, { id, name, role, msp_id }, chain.enroll); // adds it and enrolls it, or neither
      done.push(`${id}: added as ${role} in ${msp_id}`);
    } else {
      await chain.enroll(id, role, msp_id); // a no-op if its identity is already there
      done.push(`${id}: already there`);
    }

    if (!username) continue;
    const { rows: users } = await db.query('SELECT 1 FROM users WHERE username = $1', [username]);
    if (users.length === 0) {
      await createUser(db, { username, password, business: id });
      done.push(`${username}: login for ${id}`);
    }
  }
  return done;
}

// Runs only with `npm run demo:setup`.
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  if (process.env.NODE_ENV === 'production') {
    console.error('demo:setup creates logins with a shared password: not in production');
    process.exit(1);
  }
  const password = process.env.DEMO_PASSWORD ?? DEMO_PASSWORD;
  const db = await openDatabase(process.env.DB_DIR ?? '.data/pglite');
  const ledger = await ledgerFromEnv(db);
  try {
    if (!ledger.chain) throw new Error('set LEDGER=local-chaincode or fabric: the database ledger has no identities to give');
    for (const line of await setupDemo(db, ledger.chain, { password })) console.log(line);
    console.log(`\nLedger: ${ledger.kind}. Log in as admin, maker, depot, chemist or inspector, password "${password}".`);
  } catch (err) {
    console.error(`demo setup failed: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await ledger.close();
    await db.close();
  }
}
