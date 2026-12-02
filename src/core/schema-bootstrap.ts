import migration0001 from "../../migrations/0001_initial.sql?raw";
import migration0002 from "../../migrations/0002_platform_oauth.sql?raw";
import migration0003 from "../../migrations/0003_sync_foundation.sql?raw";
import migration0004 from "../../migrations/0004_mcp_oauth_hardening.sql?raw";
import migration0005 from "../../migrations/0005_campaign_execution.sql?raw";
import migration0006 from "../../migrations/0006_account_lifecycle.sql?raw";
import migration0007 from "../../migrations/0007_fx_native_currency.sql?raw";
import migration0008 from "../../migrations/0008_sync_progress.sql?raw";
import migration0009 from "../../migrations/0009_retire_legacy_sync_rows.sql?raw";
import migration0010 from "../../migrations/0010_funnel_metrics.sql?raw";
import migration0011 from "../../migrations/0011_brands.sql?raw";

// Ordered list of every migration. New migrations must be appended here as well as
// placed in /migrations for `cf d1 migrations apply`.
export const MIGRATIONS: Array<{ name: string; sql: string }> = [
  { name: "0001_initial.sql", sql: migration0001 },
  { name: "0002_platform_oauth.sql", sql: migration0002 },
  { name: "0003_sync_foundation.sql", sql: migration0003 },
  { name: "0004_mcp_oauth_hardening.sql", sql: migration0004 },
  { name: "0005_campaign_execution.sql", sql: migration0005 },
  { name: "0006_account_lifecycle.sql", sql: migration0006 },
  { name: "0007_fx_native_currency.sql", sql: migration0007 },
  { name: "0008_sync_progress.sql", sql: migration0008 },
  { name: "0009_retire_legacy_sync_rows.sql", sql: migration0009 },
  { name: "0010_funnel_metrics.sql", sql: migration0010 },
  { name: "0011_brands.sql", sql: migration0011 },
];

let bootstrapped = false;

// Comments are removed before splitting so a semicolon inside a comment never splits
// a statement. Migrations must not put semicolons inside string literals.
export function splitSqlStatements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.toUpperCase().startsWith("PRAGMA"));
}

// Applies each migration exactly once. Migrations already applied by
// `cf d1 migrations apply` (recorded in d1_migrations) are skipped, so ALTER TABLE
// statements never run twice.
export async function ensureD1Schema(db: D1Database): Promise<void> {
  if (bootstrapped) return;

  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS app_schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      )`,
    )
    .run();

  const applied = new Set<string>();
  const own = await db.prepare(`SELECT name FROM app_schema_migrations`).all<{ name: string }>();
  for (const r of own.results ?? []) applied.add(r.name);

  const hasD1Table = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'`)
    .first<{ name: string }>();
  if (hasD1Table) {
    const d1 = await db.prepare(`SELECT name FROM d1_migrations`).all<{ name: string }>();
    for (const r of d1.results ?? []) applied.add(r.name);
  }

  for (const m of MIGRATIONS) {
    if (applied.has(m.name)) continue;
    for (const stmt of splitSqlStatements(m.sql)) {
      try {
        await db.prepare(stmt).run();
      } catch (err) {
        // A column added by an earlier partial run is the only error safe to skip.
        const msg = err instanceof Error ? err.message : String(err);
        if (!/duplicate column name/i.test(msg)) throw err;
      }
    }
    await db.prepare(`INSERT OR IGNORE INTO app_schema_migrations (name) VALUES (?)`).bind(m.name).run();
    // Record it for `cf d1 migrations apply` too, so a later CLI run does not re-apply it.
    if (hasD1Table) {
      await db.prepare(`INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)`).bind(m.name).run();
    }
  }
  bootstrapped = true;
}
