// Logins for business staff and admins.
//
//   app.get('/auth/me', requireUser(db), ...)
//   app.post('/drugs', requireUser(db), requireRole('manufacturer'), ...)
//
// Passwords are kept as scrypt hashes. A login returns a random token that is
// sent as "Authorization: Bearer <token>"; only its SHA-256 is stored.

import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);

export const SESSION_HOURS = 12;
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

//scrypt cost (OWASP: N=2^14, r=8, p=5), stored with each hash so it can be raised later
const COST = { N: 16384, r: 8, p: 5 };
const KEY_LENGTH = 32;

export class AuthError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const wrongLogin = () => new AuthError(401, 'invalid_credentials', 'wrong username or password');

//PASSWORDS

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEY_LENGTH, COST);
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function checkPassword(password, stored) {
  const [, N, r, p, salt, key] = stored.split('$');
  const expected = Buffer.from(key, 'base64');
  const actual = await scryptAsync(password, Buffer.from(salt, 'base64'), expected.length, { N: +N, r: +r, p: +p });
  return timingSafeEqual(actual, expected);
}

//Checked when the username doesn't exist, so a wrong username takes as long as a wrong password
const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'));

//SESSIONS

export async function login(db, username, password) {
  const { rows } = await db.query('SELECT * FROM users WHERE username = $1', [username]);
  const user = rows[0];
  if (!user) {
    await checkPassword(password, DUMMY_HASH);
    throw wrongLogin();
  }
  if (user.locked_until && user.locked_until > new Date()) {
    throw new AuthError(429, 'locked', `too many failed logins, try again after ${user.locked_until.toISOString()}`);
  }

  if (!(await checkPassword(password, user.password_hash))) {
    // The 5th failure locks the account for 15 minutes and starts the count again
    await db.query(
      `UPDATE users
          SET failed_logins = CASE WHEN failed_logins + 1 >= $2 THEN 0 ELSE failed_logins + 1 END,
              locked_until  = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) END
        WHERE id = $1`,
      [user.id, MAX_FAILED_LOGINS, LOCK_MINUTES],
    );
    throw wrongLogin();
  }
  if (user.disabled) throw new AuthError(403, 'disabled', 'this account is disabled');

  await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [user.id]);
  await db.query('DELETE FROM sessions WHERE expires_at < now()');

  const token = randomBytes(32).toString('base64url');
  const { rows: saved } = await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(hours => $3)) RETURNING expires_at`,
    [sha256(token), user.id, SESSION_HOURS],
  );
  return { token, expires_at: saved[0].expires_at.toISOString(), user: await profile(db, user.id) };
}

export async function logout(db, token) {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
}

//What the app is told about a user, and what routes see as req.user
async function profile(db, userId) {
  const { rows } = await db.query(
    `SELECT u.id, u.username, u.is_admin, b.id AS business, b.name AS business_name, b.role, b.msp_id
       FROM users u LEFT JOIN businesses b ON b.id = u.business_id
      WHERE u.id = $1`,
    [userId],
  );
  return publicUser(rows[0]);
}

function publicUser(row) {
  return {
    username: row.username,
    role: row.is_admin ? 'admin' : row.role,
    business: row.business ?? null,
    business_name: row.business_name ?? null,
  };
}

//MIDDLEWARE

const BEARER = /^Bearer ([A-Za-z0-9_-]{20,100})$/;

//Sets req.user, or answers 401
export function requireUser(db) {
  return async (req, res, next) => {
    const token = BEARER.exec(req.get('authorization') ?? '')?.[1];
    if (!token) return res.status(401).json({ error: 'unauthorized', detail: 'log in first' });

    const { rows } = await db.query(
      `SELECT u.id, u.username, u.is_admin, b.id AS business, b.name AS business_name, b.role, b.msp_id
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN businesses b ON b.id = u.business_id
        WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT u.disabled`,
      [sha256(token)],
    );
    if (!rows[0]) return res.status(401).json({ error: 'unauthorized', detail: 'session expired, log in again' });

    req.user = { id: rows[0].id, ...publicUser(rows[0]), msp_id: rows[0].msp_id };
    req.token = token;
    return next();
  };
}

//After requireUser: answers 403 unless the user has one of these roles
export function requireRole(...roles) {
  return (req, res, next) => {
    if (roles.includes(req.user.role)) return next();
    return res.status(403).json({ error: 'forbidden', detail: `a ${req.user.role} may not do this` });
  };
}

//ACCOUNT

export async function changePassword(db, user, current, next, keepToken) {
  const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
  if (!(await checkPassword(current, rows[0].password_hash))) throw wrongLogin();
  if (next === current) throw new AuthError(400, 'invalid_request', 'the new password must be different');

  await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, await hashPassword(next)]);
  // Log out every other device
  await db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [user.id, sha256(keepToken)]);
}

//Adds a business and gets it a Fabric identity. Both happen or neither does
export async function createBusiness(db, { id, name, role, msp_id }, enroll) {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO businesses (id, name, role, msp_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      [id, name, role, msp_id],
    );
    if (!rows[0]) throw new AuthError(409, 'conflict', `business ${id} already exists`);

    try {
      await enroll(id, role, msp_id);
    } catch (err) {
      throw new AuthError(422, 'enrollment_failed', err.message);
    }
    return { id, name, role, msp_id };
  });
}

export async function createUser(db, { username, password, business, admin = false }) {
  if (!admin) {
    const { rows } = await db.query('SELECT id FROM businesses WHERE id = $1', [business]);
    if (!rows[0]) throw new AuthError(404, 'not_found', `no business ${business}`);
  }
  const { rows } = await db.query(
    `INSERT INTO users (username, password_hash, business_id, is_admin) VALUES ($1, $2, $3, $4)
     ON CONFLICT (username) DO NOTHING RETURNING id`,
    [username, await hashPassword(password), admin ? null : business, admin],
  );
  if (!rows[0]) throw new AuthError(409, 'conflict', `username ${username} is taken`);
  return profile(db, rows[0].id);
}

// Disabling also ends every session of that user at once
export async function setDisabled(db, username, disabled) {
  const { rows } = await db.query('UPDATE users SET disabled = $2 WHERE username = $1 RETURNING id', [username, disabled]);
  if (!rows[0]) throw new AuthError(404, 'not_found', `no user ${username}`);
  if (disabled) await db.query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
  return profile(db, rows[0].id);
}

// For the create-admin script: creates the admin, or resets its password, unlocks it and logs it out everywhere

export async function upsertAdmin(db, username, password) {
  const { rows } = await db.query(
    `INSERT INTO users (username, password_hash, is_admin) VALUES ($1, $2, true)
     ON CONFLICT (username) DO UPDATE
        SET password_hash = EXCLUDED.password_hash, disabled = false, failed_logins = 0, locked_until = NULL
      WHERE users.is_admin
     RETURNING id`,
    [username, await hashPassword(password)],
  );
  if (!rows[0]) throw new AuthError(409, 'conflict', `${username} is a business user, not an admin`);
  await db.query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
}