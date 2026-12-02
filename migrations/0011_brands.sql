-- Brands group a workspace's connections by the business they belong to.
CREATE TABLE IF NOT EXISTS brands (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'teal',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_brands_name ON brands(workspace_id, name COLLATE NOCASE);
ALTER TABLE connections ADD COLUMN brand_id TEXT;
CREATE INDEX IF NOT EXISTS idx_connections_brand ON connections(workspace_id, brand_id);
