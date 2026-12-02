-- Idempotent metric upserts: one row per (workspace, row_key). row_key is built in code
-- from every dimension column, so re-syncing the same window updates rows instead of adding them.
ALTER TABLE daily_metrics ADD COLUMN row_key TEXT;
UPDATE daily_metrics SET row_key = date || '|' || channel || '|' || source_type || '|' || account_id || '|' || COALESCE(campaign_id, '') || '|' || COALESCE(ad_group_id, '') || '|' || COALESCE(creative_id, '') || '|' || attribution_window WHERE row_key IS NULL;
DELETE FROM daily_metrics WHERE rowid NOT IN (SELECT MAX(rowid) FROM daily_metrics GROUP BY workspace_id, row_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_metrics_row ON daily_metrics(workspace_id, row_key);

ALTER TABLE audience_breakdowns ADD COLUMN account_id TEXT NOT NULL DEFAULT '';
ALTER TABLE audience_breakdowns ADD COLUMN row_key TEXT;
UPDATE audience_breakdowns SET row_key = date || '|' || channel || '|' || account_id || '|' || dimension_type || '|' || dimension_value WHERE row_key IS NULL;
DELETE FROM audience_breakdowns WHERE rowid NOT IN (SELECT MAX(rowid) FROM audience_breakdowns GROUP BY workspace_id, row_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_audience_breakdowns_row ON audience_breakdowns(workspace_id, row_key);

-- Each background or manual sync is recorded so the UI can show progress and failures.
CREATE TABLE IF NOT EXISTS sync_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL,
  trigger TEXT NOT NULL CHECK (trigger IN ('cron', 'manual', 'backfill')),
  workflow_instance_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  rows_upserted INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sync_runs_conn ON sync_runs(workspace_id, connection_id, created_at DESC);
