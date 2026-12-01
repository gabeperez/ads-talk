// Shared test doubles for channel adapter tests: an in-memory WorkspaceDB, a fake R2
// bucket, and a fetch router that records every request.
import type { AdapterContext, AdapterConnection, PlatformCredentials } from "../../src/connectors/adapters/types.ts";
import type { EnvBindings } from "../../src/core/types.ts";
import type { WorkspaceDB } from "../../src/core/workspace-db.ts";

type Row = Record<string, unknown>;

export class FakeWdb {
  readonly workspaceId = "ws_test";
  tables: Record<string, Row[]> = {};
  // Workspace currency for FX conversion; tests that need conversion set it explicitly.
  currency = "USD";

  async getWorkspace() {
    return { id: this.workspaceId, currency: this.currency, wrapped_dek: "", kek_version: "v1" };
  }

  private rows(table: string): Row[] {
    this.tables[table] ??= [];
    return this.tables[table]!;
  }

  async first<T>(sql: string, ...params: unknown[]): Promise<T | null> {
    const table = /FROM (\w+)/.exec(sql)?.[1] ?? "";
    const rows = this.rows(table);
    if (table === "creative_assets") {
      const [channel, sourceType, externalId] = params;
      return (rows.find((r) => r.channel === channel && r.source_type === sourceType && r.external_id === externalId) ??
        null) as T | null;
    }
    const [channel, externalId] = params;
    return (rows.find((r) => r.channel === channel && r.external_id === externalId) ?? null) as T | null;
  }

  async all<T>(sql: string, ...params: unknown[]): Promise<T[]> {
    const table = /FROM (\w+)/.exec(sql)?.[1] ?? "";
    let rows = this.rows(table);
    if (table === "creative_assets" && sql.includes("r2_thumb_key IS NOT NULL")) {
      const channel = params[0] ?? /channel = '(\w+)'/.exec(sql)?.[1];
      rows = rows.filter((r) => r.r2_thumb_key && r.channel === channel);
    }
    return rows as T[];
  }

  async insert(table: string, data: Row) {
    this.rows(table).push({ ...data });
    return { success: true };
  }

  async updateById(table: string, id: string, updates: Row) {
    const row = this.rows(table).find((r) => r.id === id);
    if (row) Object.assign(row, updates);
    return { success: true };
  }

  async upsertRows(table: string, rows: Row[], keys: string[]): Promise<number> {
    const existing = this.rows(table);
    for (const r of rows) {
      const hit = existing.find((e) => keys.every((k) => e[k] === r[k]));
      if (hit) Object.assign(hit, r);
      else existing.push({ ...r });
    }
    return rows.length;
  }

  buildR2Key(prefix: string, name: string): string {
    return `workspaces/${this.workspaceId}/${prefix}/${name}`;
  }
}

export class FakeR2 {
  objects = new Map<string, unknown>();
  async head(key: string) {
    return this.objects.has(key) ? {} : null;
  }
  async put(key: string, value: unknown) {
    this.objects.set(key, value);
    return {};
  }
}

export interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

export type Route = (url: URL, call: RecordedCall) => Response | unknown | undefined;

// Installs a fetch mock. Each route returns a Response, a JSON-able object (sent as 200),
// or undefined to fall through. Unmatched requests fail the test loudly.
export function installFetch(routes: Route[]): RecordedCall[] {
  const calls: RecordedCall[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const call: RecordedCall = {
      url,
      method: (init.method ?? "GET").toUpperCase(),
      headers,
      body: typeof init.body === "string" ? init.body : null,
    };
    calls.push(call);
    for (const route of routes) {
      const out = route(new URL(url), call);
      if (out === undefined) continue;
      if (out instanceof Response) return out;
      return json(out);
    }
    throw new Error(`Unexpected fetch: ${call.method} ${url}`);
  }) as typeof fetch;
  return calls;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function imageResponse(): Response {
  return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "content-type": "image/jpeg" } });
}

export function makeCtx(opts: {
  channel: AdapterConnection["channel"];
  accountId: string;
  metadata?: Record<string, unknown>;
  credentials?: Partial<PlatformCredentials>;
  env?: Partial<EnvBindings>;
  startDate: string;
  endDate: string;
  currency?: string;
}): { ctx: AdapterContext; wdb: FakeWdb; storage: FakeR2; archived: Array<{ label: string; payload: unknown }> } {
  const wdb = new FakeWdb();
  const storage = new FakeR2();
  const archived: Array<{ label: string; payload: unknown }> = [];
  const ctx: AdapterContext = {
    wdb: wdb as unknown as WorkspaceDB,
    storage: storage as unknown as R2Bucket,
    env: (opts.env ?? {}) as EnvBindings,
    connection: {
      id: "con_1",
      channel: opts.channel,
      authMode: "oauth",
      accountId: opts.accountId,
      accountName: "Test account",
      metadata: opts.metadata ?? {},
    },
    credentials: { accessToken: "tok_123", ...opts.credentials },
    startDate: opts.startDate,
    endDate: opts.endDate,
    currency: opts.currency ?? "USD",
    archive: async (label, payload) => {
      archived.push({ label, payload });
      return `raw/${label}`;
    },
  };
  return { ctx, wdb, storage, archived };
}
