-- Funnel steps reported by the ad platforms, kept separately so the dashboard can show
-- link clicks -> landing page views -> add to cart -> checkout -> purchase, and leads.
-- conversions stays as purchases + leads + registrations.
ALTER TABLE daily_metrics ADD COLUMN link_clicks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE daily_metrics ADD COLUMN landing_page_views INTEGER NOT NULL DEFAULT 0;
ALTER TABLE daily_metrics ADD COLUMN add_to_cart REAL NOT NULL DEFAULT 0;
ALTER TABLE daily_metrics ADD COLUMN checkouts REAL NOT NULL DEFAULT 0;
ALTER TABLE daily_metrics ADD COLUMN purchases REAL NOT NULL DEFAULT 0;
ALTER TABLE daily_metrics ADD COLUMN leads REAL NOT NULL DEFAULT 0;
ALTER TABLE daily_metrics ADD COLUMN registrations REAL NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_metrics_ws_campaign ON daily_metrics(workspace_id, campaign_id, date);
