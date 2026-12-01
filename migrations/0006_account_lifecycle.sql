-- Account lifecycle: email verification, password reset tokens, login throttling,
-- account deletion tombstones, and Meta data deletion requests.

ALTER TABLE users ADD COLUMN email_verified_at TEXT;
ALTER TABLE users ADD COLUMN deleted_at TEXT;

-- Single-use tokens for password reset and email verification. Only the SHA-256 hash is stored.
CREATE TABLE IF NOT EXISTS account_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('password_reset', 'email_verify')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_account_tokens_user ON account_tokens(user_id, purpose);

-- Failed sign-in counter per hashed email, used to require Turnstile after repeated failures.
CREATE TABLE IF NOT EXISTS login_attempts (
  key_hash TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  window_started_at TEXT NOT NULL
);

-- Platform-initiated deletion requests (Meta Data Deletion Callback). The platform user id is
-- stored only as a SHA-256 hash. The confirmation code is what the person sees.
-- (No semicolons in comments here: schema-bootstrap splits statements on them.)
CREATE TABLE IF NOT EXISTS data_deletion_requests (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  confirmation_code TEXT NOT NULL UNIQUE,
  platform_user_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('received', 'completed', 'failed')),
  connections_deleted INTEGER NOT NULL DEFAULT 0,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT
);
