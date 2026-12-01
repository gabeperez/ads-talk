-- Real platform execution for campaign plans.
-- Rebuilds campaign_plans to widen the status CHECK (adds 'launching' and 'launch_failed')
-- and adds columns recording what was created on the ad platform.
-- campaign_plans is not referenced by any other table, so the rebuild is safe.

CREATE TABLE campaign_plans_v5 (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  channel TEXT NOT NULL,
  account_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'pending_approval', 'launching', 'launch_failed', 'approved_paused', 'active', 'rejected', 'rolled_back')),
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
  execution_json TEXT,
  last_platform_status TEXT,
  last_platform_error TEXT,
  last_platform_checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO campaign_plans_v5 (
  id, workspace_id, title, channel, account_id, status, spec_json, diff_json, guardrail_report_json,
  max_7d_spend_exposure, drafted_by_user_id, drafted_by_client, approved_by_user_id, approved_at,
  activated_by_user_id, activated_at, external_campaign_id, created_at, updated_at
)
SELECT
  id, workspace_id, title, channel, account_id, status, spec_json, diff_json, guardrail_report_json,
  max_7d_spend_exposure, drafted_by_user_id, drafted_by_client, approved_by_user_id, approved_at,
  activated_by_user_id, activated_at, external_campaign_id, created_at, updated_at
FROM campaign_plans;

DROP TABLE campaign_plans;

ALTER TABLE campaign_plans_v5 RENAME TO campaign_plans;

CREATE INDEX IF NOT EXISTS idx_plans_ws_status ON campaign_plans(workspace_id, status);

-- The previous executor stored invented 'paused_<channel>_xxxx' IDs for plans it never sent
-- to a platform. Those plans never existed on an ad account: say so instead of showing them as live.
UPDATE campaign_plans
SET status = 'launch_failed',
    last_platform_error = 'Nothing was created on the ad platform for this plan (it was only recorded locally by an earlier version). Approve it again to launch it for real.'
WHERE substr(external_campaign_id, 1, 7) = 'paused_' AND status IN ('approved_paused', 'active');

UPDATE campaign_plans
SET external_campaign_id = NULL
WHERE substr(external_campaign_id, 1, 7) = 'paused_';
