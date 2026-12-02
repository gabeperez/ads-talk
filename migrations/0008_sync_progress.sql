-- Long backfills run as one Workflow step per date chunk. heartbeat_at moves after every
-- chunk so a slow but healthy run is not mistaken for a lost one, and progress shows how
-- far it got (for example "4/12").
ALTER TABLE sync_runs ADD COLUMN heartbeat_at TEXT;
ALTER TABLE sync_runs ADD COLUMN progress TEXT;
CREATE INDEX IF NOT EXISTS idx_sync_runs_active ON sync_runs(workspace_id, status);
