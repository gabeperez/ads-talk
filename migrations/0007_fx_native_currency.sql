-- Money columns are stored in the workspace currency; these keep the platform's original
-- figures and the daily rate used, so every converted number can be audited.
ALTER TABLE daily_metrics ADD COLUMN native_currency TEXT;
ALTER TABLE daily_metrics ADD COLUMN native_spend REAL;
ALTER TABLE daily_metrics ADD COLUMN native_revenue REAL;
ALTER TABLE daily_metrics ADD COLUMN fx_rate REAL;
ALTER TABLE audience_breakdowns ADD COLUMN native_currency TEXT;
ALTER TABLE audience_breakdowns ADD COLUMN fx_rate REAL;
