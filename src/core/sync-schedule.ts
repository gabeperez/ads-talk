// Sync cadence, shared by the scheduler and the dashboard footer so the page states the
// schedule the Worker actually runs. The hourly cron itself is in cloudflare.config.ts.
export const SYNC_CRON_DESCRIPTION = "every hour";
export const HOURLY_LOOKBACK_DAYS = 3;
export const DEEP_LOOKBACK_DAYS = 28;
export const DEEP_SYNC_UTC_HOUR = 18; // 03:00 JST
