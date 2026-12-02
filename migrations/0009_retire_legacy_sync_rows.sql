-- The previous sync engine stored Meta at campaign level (window 7d_click_1d_view), organic
-- posts under organic_lifetime, and GA4/Windsor rows without a campaign. The current engine
-- writes different row keys for the same days, so keeping both would double count. These
-- rows are removed, and the scheduler re-pulls 365 days for every live connection once
-- (connections.metadata_json gets "syncEngine": 2 when that backfill is queued).
DELETE FROM daily_metrics WHERE attribution_window IN ('7d_click_1d_view', 'organic_lifetime');
DELETE FROM daily_metrics WHERE attribution_window IN ('ga4_data_driven', 'windsor_bridge') AND campaign_id IS NULL;
