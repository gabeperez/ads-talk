import migrationSql from "../../migrations/0001_initial.sql?raw";

let bootstrapped = false;

// Ensures local Miniflare/D1 dev environments have all tables ready on first request.
// Safe and idempotent because every statement uses CREATE TABLE/INDEX IF NOT EXISTS.
export async function ensureD1Schema(db: D1Database): Promise<void> {
  if (bootstrapped) return;
  const statements = migrationSql
    .split(";")
    .map((s) =>
      s
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((s) => s.length > 0 && !s.toUpperCase().startsWith("PRAGMA"));

  for (const stmt of statements) {
    await db.prepare(stmt).run();
  }
  bootstrapped = true;
}
