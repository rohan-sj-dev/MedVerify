// Creates an admin login, or resets its password if it exists.
//
//   read -rsp 'password: ' ADMIN_PASSWORD; export ADMIN_PASSWORD
//   npm run create-admin -- admin
//
// The password comes from ADMIN_PASSWORD so it never lands in the shell history.

import { upsertAdmin } from './auth.js';
import { NewUser } from './contracts/auth.js';
import { openDatabase } from './db.js';

const username = process.argv[2];
const password = process.env.ADMIN_PASSWORD ?? '';

const check = NewUser.pick({ username: true, password: true }).safeParse({ username, password });
if (!check.success) {
  console.error(check.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n'));
  console.error('usage: ADMIN_PASSWORD=... npm run create-admin -- <username>');
  process.exit(1);
}

const db = await openDatabase(process.env.DB_DIR ?? '.data/pglite');
await upsertAdmin(db, username, password);
await db.close();
console.log(`admin ${username} is ready`);