-- Platform 1-Click OAuth State & Pending Account Discovery Selection

CREATE TABLE IF NOT EXISTS platform_oauth_states (
  id TEXT PRIMARY KEY,
  state_hash TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('meta', 'google', 'tiktok', 'linkedin', 'x')),
  code_verifier TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_platform_oauth_states_ws ON platform_oauth_states(workspace_id, expires_at);

CREATE TABLE IF NOT EXISTS platform_oauth_pending (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('meta', 'google', 'tiktok', 'linkedin', 'x')),
  encrypted_token_payload TEXT NOT NULL,
  discovered_accounts_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_platform_oauth_pending_ws ON platform_oauth_pending(workspace_id, expires_at);
