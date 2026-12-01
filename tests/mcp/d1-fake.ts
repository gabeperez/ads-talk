import { MIGRATIONS, splitSqlStatements } from "../../src/core/schema-bootstrap.ts";

// In-memory D1 fake backed by Node's built-in SQLite (node:sqlite), running the real migrations.
// Loaded through a computed specifier because the project has no @types/node.

interface SqliteStatement {
  all(...params: unknown[]): Record<string, unknown>[];
  get(...params: unknown[]): Record<string, unknown> | undefined;
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}
interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
}

const SQLITE_MODULE = "node:sqlite";

function normalize(params: unknown[]): unknown[] {
  return params.map((p) => (p === undefined ? null : typeof p === "boolean" ? (p ? 1 : 0) : p));
}

class FakeStatement {
  constructor(
    private readonly db: SqliteDatabase,
    readonly sql: string,
    private readonly params: unknown[] = [],
  ) {}

  bind(...params: unknown[]) {
    return new FakeStatement(this.db, this.sql, normalize(params));
  }

  async first<T>(column?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.params);
    if (!row) return null;
    const plain = { ...row };
    return (column ? (plain[column] as T) : (plain as T)) ?? null;
  }

  async all<T>() {
    const rows = this.db.prepare(this.sql).all(...this.params).map((r) => ({ ...r }));
    return { results: rows as T[], success: true, meta: {} };
  }

  async run() {
    return this.runSync();
  }

  runSync() {
    const res = this.db.prepare(this.sql).run(...this.params);
    return { success: true, results: [], meta: { changes: Number(res.changes), last_row_id: Number(res.lastInsertRowid) } };
  }
}

export interface FakeD1Handle {
  d1: D1Database;
  raw: SqliteDatabase;
}

export async function createFakeD1(): Promise<FakeD1Handle> {
  const mod = (await import(/* @vite-ignore */ SQLITE_MODULE)) as { DatabaseSync: new (path: string) => SqliteDatabase };
  const raw = new mod.DatabaseSync(":memory:");
  for (const m of MIGRATIONS) {
    for (const stmt of splitSqlStatements(m.sql)) raw.exec(stmt);
  }
  const d1 = {
    prepare: (sql: string) => new FakeStatement(raw, sql),
    async batch(statements: FakeStatement[]) {
      raw.exec("BEGIN");
      try {
        const out = statements.map((s) => s.runSync());
        raw.exec("COMMIT");
        return out;
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(sql: string) {
      raw.exec(sql);
      return { count: 0, duration: 0 };
    },
  };
  return { d1: d1 as unknown as D1Database, raw };
}

export function seedUserWithWorkspaces(
  raw: SqliteDatabase,
  userId: string,
  workspaces: Array<{ id: string; name: string; role?: string }>,
) {
  raw.prepare(`INSERT INTO users (id, email, password_hash, display_name) VALUES (?, ?, 'x', ?)`).run(
    userId,
    `${userId}@example.com`,
    userId,
  );
  raw.prepare(`INSERT OR IGNORE INTO organizations (id, name, owner_user_id) VALUES (?, 'Org', ?)`).run(`org_${userId}`, userId);
  for (const w of workspaces) {
    raw
      .prepare(
        `INSERT INTO workspaces (id, org_id, name, slug, ingest_email_token, wrapped_dek) VALUES (?, ?, ?, ?, ?, 'test-dek')`,
      )
      .run(w.id, `org_${userId}`, w.name, w.id, `ingest_${w.id}`);
    raw
      .prepare(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)`)
      .run(w.id, userId, w.role ?? "owner");
  }
}
