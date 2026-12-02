// Minimal D1Database stand-in backed by node:sqlite so account flows run against real SQL
// and the real migrations (foreign keys on, like D1).
import { MIGRATIONS, splitSqlStatements } from "../../src/core/schema-bootstrap.ts";

// node:sqlite ships with Node 22.5+, but the project's @types/node predates it, so it is
// loaded by name with a local type.
interface SqliteStatement {
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
  run(...params: unknown[]): { changes: number | bigint };
}
interface DatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}
const sqliteModule = "node:sqlite";
const { DatabaseSync } = (await import(/* @vite-ignore */ sqliteModule)) as {
  DatabaseSync: new (path: string) => DatabaseSync;
};

type Bindable = string | number | bigint | null | Uint8Array;

function normalize(args: unknown[]): Bindable[] {
  return args.map((a) => (a === undefined ? null : typeof a === "boolean" ? (a ? 1 : 0) : (a as Bindable)));
}

class ShimStatement {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    readonly params: Bindable[] = [],
  ) {}

  bind(...args: unknown[]) {
    return new ShimStatement(this.db, this.sql, normalize(args));
  }

  async first<T>(): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.params);
    return (row ? { ...row } : null) as T | null;
  }

  async all<T>(): Promise<{ results: T[]; success: true }> {
    const rows = this.db.prepare(this.sql).all(...this.params);
    return { results: rows.map((r) => ({ ...r })) as T[], success: true };
  }

  async run() {
    const res = this.db.prepare(this.sql).run(...this.params);
    return { success: true, meta: { changes: Number(res.changes) } };
  }
}

export function createD1Shim(): { d1: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  for (const m of MIGRATIONS) {
    for (const stmt of splitSqlStatements(m.sql)) raw.exec(stmt);
  }
  const d1 = {
    prepare: (sql: string) => new ShimStatement(raw, sql),
    async batch(stmts: ShimStatement[]) {
      raw.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        raw.exec("COMMIT");
        return out;
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return { d1: d1 as unknown as D1Database, raw };
}
