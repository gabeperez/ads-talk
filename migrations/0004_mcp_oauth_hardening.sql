-- MCP OAuth hardening: confidential DCR clients, resource indicators, refresh token families.
ALTER TABLE mcp_oauth_clients ADD COLUMN token_endpoint_auth_method TEXT NOT NULL DEFAULT 'none';
ALTER TABLE mcp_oauth_clients ADD COLUMN client_secret_hash TEXT;

ALTER TABLE mcp_oauth_codes ADD COLUMN resource TEXT;
ALTER TABLE mcp_oauth_codes ADD COLUMN grant_id TEXT;

-- One grant per consent. Access and refresh tokens issued from it form a rotation family,
-- so revoking the grant (or detecting refresh token reuse) kills every token in it.
CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  allowed_workspace_ids_json TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'draft')),
  resource TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_reason TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_mcp_grants_user ON mcp_oauth_grants(user_id);

ALTER TABLE mcp_oauth_tokens ADD COLUMN grant_id TEXT;
ALTER TABLE mcp_oauth_tokens ADD COLUMN kind TEXT NOT NULL DEFAULT 'access';
ALTER TABLE mcp_oauth_tokens ADD COLUMN resource TEXT;
ALTER TABLE mcp_oauth_tokens ADD COLUMN rotated_at TEXT;
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_grant ON mcp_oauth_tokens(grant_id);

-- Backfill: every pre-existing access token becomes its own grant so listing and revoke keep working.
INSERT OR IGNORE INTO mcp_oauth_grants (id, user_id, client_id, client_name, allowed_workspace_ids_json, scope, expires_at, revoked_at, last_used_at, created_at)
SELECT id, user_id, client_id, client_name, allowed_workspace_ids_json, scope, expires_at, revoked_at, last_used_at, created_at
FROM mcp_oauth_tokens WHERE grant_id IS NULL;
UPDATE mcp_oauth_tokens SET grant_id = id WHERE grant_id IS NULL;
