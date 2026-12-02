import { describe, expect, it } from "vitest";
import { needsEngineBackfill, SYNC_ENGINE_VERSION } from "../../src/connectors/platform-sync.ts";
import { MIGRATIONS, splitSqlStatements } from "../../src/core/schema-bootstrap.ts";

interface DatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): { all(...p: unknown[]): Record<string, unknown>[]; run(...p: unknown[]): unknown };
}
const sqliteModule = "node:sqlite";
const { DatabaseSync } = (await import(/* @vite-ignore */ sqliteModule)) as {
  DatabaseSync: new (path: string) => DatabaseSync;
};

function applyMigrations(db: DatabaseSync, upTo: string) {
  for (const m of MIGRATIONS) {
    if (m.name > upTo) break;
    for (const stmt of splitSqlStatements(m.sql)) db.exec(stmt);
  }
}

describe("migration 0009 retires rows from the old sync engine", () => {
  it("removes old-engine rows and keeps CSV and current-engine rows", () => {
    const db = new DatabaseSync(":memory:");
    applyMigrations(db, "0008_sync_progress.sql");
    db.exec("PRAGMA foreign_keys = OFF");
    const insert = db.prepare(
      `INSERT INTO daily_metrics (id, workspace_id, date, channel, source_type, account_id, campaign_id, attribution_window, currency, spend, row_key)
       VALUES (?, 'ws_1', '2026-11-01', ?, ?, ?, ?, ?, 'USD', 10, ?)`,
    );
    const rows: Array<[string, string, string, string, string | null, string]> = [
      ["old_meta", "meta_ads", "paid", "act_1", "cmp_1", "7d_click_1d_view"],
      ["old_ig", "instagram_organic", "organic", "ig_1", null, "organic_lifetime"],
      ["old_ga4", "ga4", "web", "properties/1", null, "ga4_data_driven"],
      ["old_windsor", "meta_ads", "paid", "w_1", null, "windsor_bridge"],
      ["new_meta", "meta_ads", "paid", "act_1", "cmp_1", "meta_account_default"],
      ["new_ga4", "ga4", "web", "1", "cmp_g", "ga4_data_driven"],
      ["new_windsor", "meta_ads", "paid", "w_1", "cmp_w", "windsor_bridge"],
      ["csv", "x_ads", "paid", "x_1", null, "csv_reported"],
    ];
    for (const [id, ch, st, acc, cmp, win] of rows) insert.run(id, ch, st, acc, cmp, win, id);

    const m9 = MIGRATIONS.find((m) => m.name === "0009_retire_legacy_sync_rows.sql");
    expect(m9).toBeDefined();
    for (const stmt of splitSqlStatements(m9!.sql)) db.exec(stmt);

    const left = db
      .prepare("SELECT id FROM daily_metrics ORDER BY id")
      .all()
      .map((r) => r.id);
    expect(left).toEqual(["csv", "new_ga4", "new_meta", "new_windsor"]);
  });
});

describe("engine upgrade backfill", () => {
  it("flags connections from the old engine once", () => {
    expect(needsEngineBackfill("{}")).toBe(true);
    expect(needsEngineBackfill('{"currency":"JPY"}')).toBe(true);
    expect(needsEngineBackfill(JSON.stringify({ syncEngine: SYNC_ENGINE_VERSION }))).toBe(false);
    expect(needsEngineBackfill("not json")).toBe(true);
  });
});
