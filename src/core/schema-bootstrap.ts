import migration0001 from "../../migrations/0001_initial.sql?raw";
import migration0002 from "../../migrations/0002_platform_oauth.sql?raw";

let bootstrapped = false;

// Ensures local Miniflare/D1 dev environments have all tables ready on first request.
// Safe and idempotent because every statement uses CREATE TABLE/INDEX IF NOT EXISTS.
export async function ensureD1Schema(db: D1Database): Promise<void> {
  if (bootstrapped) return;
  const allSql = `${migration0001}\n;\n${migration0002}`;
  const statements = allSql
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
