-- Businesses that act on the ledger, and the staff who log in for them.

CREATE TABLE businesses (
    id          TEXT PRIMARY KEY,        -- also its Fabric identity (wallet/<id>)
    name        TEXT NOT NULL,
    role        TEXT NOT NULL CHECK (role IN ('manufacturer', 'distributor', 'pharmacy', 'regulator', 'system')),
    msp_id      TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Admins run MedVerify itself: they belong to no business and never sign on the ledger.
CREATE TABLE users (
    id             SERIAL PRIMARY KEY,
    username       TEXT NOT NULL UNIQUE,
    password_hash  TEXT NOT NULL,        -- scrypt$N$r$p$salt$key
    business_id    TEXT REFERENCES businesses (id),
    is_admin       BOOLEAN NOT NULL DEFAULT false,
    disabled       BOOLEAN NOT NULL DEFAULT false,
    failed_logins  INT NOT NULL DEFAULT 0,
    locked_until   TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (is_admin OR business_id IS NOT NULL)
);

-- Only the SHA-256 of a token is kept, so a copy of this table can't be used to log in.
CREATE TABLE sessions (
    token_hash  TEXT PRIMARY KEY,
    user_id     INT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    expires_at  TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user ON sessions (user_id);