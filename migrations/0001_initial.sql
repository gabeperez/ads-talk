-- Ads Talk Canonical Multi-Tenant D1 Schema (Migration 0001)
-- Every tenant-scoped table carries workspace_id and is accessed only via WorkspaceDB.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  labels_json TEXT NOT NULL DEFAULT '[]',
  currency TEXT NOT NULL DEFAULT 'USD',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  ingest_email_token TEXT NOT NULL UNIQUE,
  allowed_ingest_senders_json TEXT NOT NULL DEFAULT '[]',
  target_cpa REAL,
  target_roas REAL,
  target_mer REAL,
  monthly_budget_target REAL,
  wrapped_dek TEXT NOT NULL,
  kek_version TEXT NOT NULL DEFAULT 'v1',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(org_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_workspaces_org ON workspaces(org_id);

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'editor', 'viewer')),
  invited_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_ws_members_user ON workspace_members(user_id);

CREATE TABLE IF NOT EXISTS team_invites (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'editor', 'viewer')),
  scope_type TEXT NOT NULL CHECK (scope_type IN ('workspaces', 'label', 'all')),
  scope_values_json TEXT NOT NULL DEFAULT '[]',
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_team_invites_org ON team_invites(org_id);
CREATE INDEX IF NOT EXISTS idx_team_invites_email ON team_invites(email);

CREATE TABLE IF NOT EXISTS connections (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  auth_mode TEXT NOT NULL CHECK (auth_mode IN ('oauth', 'system_user', 'mcp_pkce', 'byo_token', 'csv_email', 'windsor')),
  status TEXT NOT NULL CHECK (status IN ('connected', 'needs_reauth', 'error', 'disconnected')),
  account_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  encrypted_read_credentials TEXT,
  encrypted_write_credentials TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  last_synced_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(workspace_id, channel, account_id)
);
CREATE INDEX IF NOT EXISTS idx_connections_ws ON connections(workspace_id);

CREATE TABLE IF NOT EXISTS byok_keys (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('anthropic', 'openai', 'gemini', 'openrouter')),
  label TEXT NOT NULL,
  encrypted_api_key TEXT NOT NULL,
  key_hint TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(workspace_id, provider)
);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  external_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  name TEXT NOT NULL,
  objective TEXT,
  status TEXT NOT NULL,
  daily_budget REAL,
  currency TEXT NOT NULL DEFAULT 'USD',
  utm_campaign TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(workspace_id, channel, external_id)
);
CREATE INDEX IF NOT EXISTS idx_campaigns_ws ON campaigns(workspace_id, channel);

CREATE TABLE IF NOT EXISTS ad_groups (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  campaign_id TEXT REFERENCES campaigns(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  targeting_summary_json TEXT NOT NULL DEFAULT '{}',
  placement_summary TEXT,
  daily_budget REAL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(workspace_id, channel, external_id)
);
CREATE INDEX IF NOT EXISTS idx_ad_groups_ws ON ad_groups(workspace_id, campaign_id);

CREATE TABLE IF NOT EXISTS creative_assets (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('paid', 'organic')),
  external_id TEXT NOT NULL,
  phash TEXT,
  media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video', 'carousel', 'text')),
  title TEXT NOT NULL,
  caption TEXT,
  r2_thumb_key TEXT,
  r2_media_key TEXT,
  aspect_ratio TEXT,
  duration_sec REAL,
  ai_tags_json TEXT NOT NULL DEFAULT '{}',
  landing_url TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(workspace_id, channel, source_type, external_id)
);
CREATE INDEX IF NOT EXISTS idx_creatives_ws ON creative_assets(workspace_id, source_type, channel);
CREATE INDEX IF NOT EXISTS idx_creatives_phash ON creative_assets(workspace_id, phash);

CREATE TABLE IF NOT EXISTS daily_metrics (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  channel TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('paid', 'organic', 'web', 'revenue')),
  account_id TEXT NOT NULL DEFAULT '',
  campaign_id TEXT,
  ad_group_id TEXT,
  creative_id TEXT,
  attribution_window TEXT NOT NULL DEFAULT '7d_click_1d_view',
  currency TEXT NOT NULL DEFAULT 'USD',
  spend REAL NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  reach INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  video_3s_views INTEGER NOT NULL DEFAULT 0,
  video_thruplays INTEGER NOT NULL DEFAULT 0,
  conversions REAL NOT NULL DEFAULT 0,
  revenue REAL NOT NULL DEFAULT 0,
  organic_likes INTEGER NOT NULL DEFAULT 0,
  organic_comments INTEGER NOT NULL DEFAULT 0,
  organic_shares INTEGER NOT NULL DEFAULT 0,
  organic_saves INTEGER NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  frequency REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_metrics_ws_date ON daily_metrics(workspace_id, date, channel);
CREATE INDEX IF NOT EXISTS idx_metrics_ws_creative ON daily_metrics(workspace_id, creative_id, date);

CREATE TABLE IF NOT EXISTS audience_breakdowns (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  channel TEXT NOT NULL,
  dimension_type TEXT NOT NULL CHECK (dimension_type IN ('placement', 'geo', 'age_gender', 'targeting', 'landing_page')),
  dimension_value TEXT NOT NULL,
  spend REAL NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  conversions REAL NOT NULL DEFAULT 0,
  revenue REAL NOT NULL DEFAULT 0,
  frequency REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_breakdowns_ws ON audience_breakdowns(workspace_id, dimension_type, date);

CREATE TABLE IF NOT EXISTS dashboards (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  prompt_source TEXT,
  spec_json TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id),
  share_token_hash TEXT UNIQUE,
  share_expires_at TEXT,
  share_passcode_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_dashboards_ws ON dashboards(workspace_id);

CREATE TABLE IF NOT EXISTS guardrail_policies (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  max_daily_budget REAL NOT NULL DEFAULT 500,
  max_budget_change_pct REAL NOT NULL DEFAULT 25,
  allowed_account_ids_json TEXT NOT NULL DEFAULT '[]',
  naming_pattern TEXT NOT NULL DEFAULT '{YYYYQ}_{CHANNEL}_{OBJECTIVE}_{GEO}_{CREATIVE}',
  mandatory_utm_template TEXT NOT NULL DEFAULT 'utm_source={channel}&utm_medium=paid_social&utm_campaign={campaign}&utm_content={creative}',
  kill_switch_active INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS campaign_plans (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  channel TEXT NOT NULL,
  account_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'pending_approval', 'approved_paused', 'active', 'rejected', 'rolled_back')),
  spec_json TEXT NOT NULL,
  diff_json TEXT NOT NULL,
  guardrail_report_json TEXT NOT NULL,
  max_7d_spend_exposure REAL NOT NULL DEFAULT 0,
  drafted_by_user_id TEXT REFERENCES users(id),
  drafted_by_client TEXT NOT NULL DEFAULT 'web',
  approved_by_user_id TEXT REFERENCES users(id),
  approved_at TEXT,
  activated_by_user_id TEXT REFERENCES users(id),
  activated_at TEXT,
  external_campaign_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_plans_ws_status ON campaign_plans(workspace_id, status);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_user_id TEXT REFERENCES users(id),
  actor_client TEXT NOT NULL DEFAULT 'web',
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  previous_state_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_ws_created ON audit_logs(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  allowed_workspace_ids_json TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'draft')),
  code_challenge TEXT,
  code_challenge_method TEXT,
  redirect_uri TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  allowed_workspace_ids_json TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'draft')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_oauth_tokens(user_id);

CREATE TABLE IF NOT EXISTS alert_configs (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  morning_brief_enabled INTEGER NOT NULL DEFAULT 1,
  morning_brief_hour INTEGER NOT NULL DEFAULT 8,
  fatigue_watch_enabled INTEGER NOT NULL DEFAULT 1,
  boost_radar_enabled INTEGER NOT NULL DEFAULT 1,
  email_recipients_json TEXT NOT NULL DEFAULT '[]',
  slack_webhook_encrypted TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
