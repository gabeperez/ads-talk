import { createId } from "./crypto.ts";
import { ROLE_RANK, type GuardrailPolicy, type WorkspaceContext, type WorkspaceRole } from "./types.ts";

export class AccessDeniedError extends Error {
  readonly status = 403;
  constructor(message = "Forbidden") {
    super(message);
    this.name = "AccessDeniedError";
  }
}

export class NotFoundError extends Error {
  readonly status = 404;
  constructor(message = "Not found") {
    super(message);
    this.name = "NotFoundError";
  }
}

export type TenantTable =
  | "connections"
  | "byok_keys"
  | "campaigns"
  | "ad_groups"
  | "creative_assets"
  | "daily_metrics"
  | "audience_breakdowns"
  | "dashboards"
  | "guardrail_policies"
  | "campaign_plans"
  | "audit_logs"
  | "alert_configs"
  | "sync_runs"
  | "brands";

// Structural tenant isolation boundary:
// Handlers, semantic queries, connectors, and MCP tools receive WorkspaceDB (never raw env.DB).
// Every read/write helper enforces this.ctx.workspaceId so cross-tenant SQL leaks cannot happen.
export class WorkspaceDB {
  private readonly db: D1Database;
  readonly ctx: WorkspaceContext;

  private constructor(db: D1Database, ctx: WorkspaceContext) {
    this.db = db;
    this.ctx = ctx;
  }

  static async open(
    db: D1Database,
    params: {
      userId: string;
      userEmail: string;
      workspaceId: string;
      actorClient: string;
      allowedWorkspaceIds?: string[];
      mcpScope?: "read" | "draft";
    },
  ): Promise<WorkspaceDB> {
    if (params.allowedWorkspaceIds && !params.allowedWorkspaceIds.includes(params.workspaceId)) {
      throw new AccessDeniedError("Workspace is not authorized for this MCP connection");
    }

    const row = await db
      .prepare(
        `SELECT wm.role, w.id
         FROM workspace_members wm
         JOIN workspaces w ON w.id = wm.workspace_id
         WHERE wm.workspace_id = ? AND wm.user_id = ?`,
      )
      .bind(params.workspaceId, params.userId)
      .first<{ role: WorkspaceRole; id: string }>();

    if (!row) {
      throw new AccessDeniedError("No access to this workspace");
    }

    return new WorkspaceDB(db, {
      userId: params.userId,
      userEmail: params.userEmail,
      workspaceId: params.workspaceId,
      role: row.role,
      actorClient: params.actorClient,
      mcpScope: params.mcpScope,
    });
  }

  // System-level opener ONLY for authenticated background workers (Cron/Email Worker) after verifying workspace token.
  static openSystem(db: D1Database, workspaceId: string, actorClient: string): WorkspaceDB {
    return new WorkspaceDB(db, {
      userId: "system",
      userEmail: "system@ads-talk.internal",
      workspaceId,
      role: "owner",
      actorClient,
    });
  }

  requireRole(minRole: WorkspaceRole): void {
    if (ROLE_RANK[this.ctx.role] < ROLE_RANK[minRole]) {
      throw new AccessDeniedError(`Requires ${minRole} role or higher`);
    }
  }

  requireMcpWriteDraft(): void {
    if (this.ctx.mcpScope && this.ctx.mcpScope !== "draft") {
      throw new AccessDeniedError("This MCP connection is pinned to read-only scope");
    }
  }

  get workspaceId(): string {
    return this.ctx.workspaceId;
  }

  // Scoped SELECT helper: SQL must place workspace_id = ? as the first bound placeholder.
  async all<T = Record<string, unknown>>(sql: string, ...extraParams: unknown[]): Promise<T[]> {
    const res = await this.db
      .prepare(sql)
      .bind(this.ctx.workspaceId, ...extraParams)
      .all<T>();
    return res.results ?? [];
  }

  async first<T = Record<string, unknown>>(sql: string, ...extraParams: unknown[]): Promise<T | null> {
    return this.db
      .prepare(sql)
      .bind(this.ctx.workspaceId, ...extraParams)
      .first<T>();
  }

  // Scoped write (UPDATE/DELETE): SQL must place workspace_id = ? as the first bound placeholder.
  async run(sql: string, ...extraParams: unknown[]): Promise<D1Result> {
    return this.db
      .prepare(sql)
      .bind(this.ctx.workspaceId, ...extraParams)
      .run();
  }

  // Scoped INSERT: unconditionally injects workspace_id = this.ctx.workspaceId.
  async insert(table: TenantTable, data: Record<string, unknown>): Promise<D1Result> {
    const payload: Record<string, unknown> = { ...data, workspace_id: this.ctx.workspaceId };
    const cols = Object.keys(payload);
    const placeholders = cols.map(() => "?").join(", ");
    const values = cols.map((c) => payload[c]);
    const sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`;
    return this.db.prepare(sql).bind(...values).run();
  }

  // Batched idempotent upsert: INSERT ... ON CONFLICT(workspace_id, <conflictCols>) DO UPDATE.
  // Every row gets workspace_id injected; rows must all share the same column set.
  async upsertRows(
    table: TenantTable,
    rows: Array<Record<string, unknown>>,
    conflictCols: string[],
    updateCols: string[],
  ): Promise<number> {
    if (rows.length === 0) return 0;
    const cols = [...Object.keys(rows[0]!).filter((c) => c !== "workspace_id"), "workspace_id"];
    const placeholders = cols.map(() => "?").join(", ");
    const setClause = updateCols.map((c) => `${c} = excluded.${c}`).join(", ");
    const sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})
      ON CONFLICT(workspace_id, ${conflictCols.join(", ")}) DO UPDATE SET ${setClause}`;
    const CHUNK = 50;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const stmts = rows.slice(i, i + CHUNK).map((row) => {
        const payload: Record<string, unknown> = { ...row, workspace_id: this.ctx.workspaceId };
        return this.db.prepare(sql).bind(...cols.map((c) => payload[c] ?? null));
      });
      await this.db.batch(stmts);
    }
    return rows.length;
  }

  async upsert(table: TenantTable, data: Record<string, unknown>): Promise<D1Result> {
    const payload: Record<string, unknown> = { ...data, workspace_id: this.ctx.workspaceId };
    const cols = Object.keys(payload);
    const placeholders = cols.map(() => "?").join(", ");
    const values = cols.map((c) => payload[c]);
    const sql = `INSERT OR REPLACE INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`;
    return this.db.prepare(sql).bind(...values).run();
  }

  // Scoped UPDATE by id: ALWAYS enforces WHERE workspace_id = ? AND id = ?.
  async updateById(table: TenantTable, id: string, updates: Record<string, unknown>): Promise<D1Result> {
    const safeUpdates = { ...updates };
    delete safeUpdates.workspace_id;
    delete safeUpdates.id;
    const cols = Object.keys(safeUpdates);
    if (cols.length === 0) {
      throw new Error("No columns provided for update");
    }
    const setClause = cols.map((c) => `${c} = ?`).join(", ");
    const values = cols.map((c) => safeUpdates[c]);
    const sql = `UPDATE ${table} SET ${setClause} WHERE workspace_id = ? AND id = ?`;
    return this.db.prepare(sql).bind(...values, this.ctx.workspaceId, id).run();
  }

  async deleteById(table: TenantTable, id: string): Promise<D1Result> {
    return this.db
      .prepare(`DELETE FROM ${table} WHERE workspace_id = ? AND id = ?`)
      .bind(this.ctx.workspaceId, id)
      .run();
  }

  async deleteMetricsRange(
    channel: string,
    accountId: string,
    startDate: string,
    endDate: string,
  ): Promise<D1Result> {
    return this.db
      .prepare(
        `DELETE FROM daily_metrics
         WHERE workspace_id = ? AND channel = ? AND account_id = ? AND date >= ? AND date <= ?`,
      )
      .bind(this.ctx.workspaceId, channel, accountId, startDate, endDate)
      .run();
  }

  async getWorkspace() {
    const ws = await this.first<{
      id: string;
      org_id: string;
      name: string;
      slug: string;
      labels_json: string;
      currency: string;
      timezone: string;
      ingest_email_token: string;
      allowed_ingest_senders_json: string;
      target_cpa: number | null;
      target_roas: number | null;
      target_mer: number | null;
      monthly_budget_target: number | null;
      wrapped_dek: string;
      kek_version: string;
      created_at: string;
    }>(`SELECT * FROM workspaces WHERE id = ?`);
    if (!ws) throw new NotFoundError("Workspace not found");
    return ws;
  }

  async getGuardrailPolicy(): Promise<GuardrailPolicy> {
    const row = await this.first<{
      workspace_id: string;
      max_daily_budget: number;
      max_budget_change_pct: number;
      allowed_account_ids_json: string;
      naming_pattern: string;
      mandatory_utm_template: string;
      kill_switch_active: number;
      updated_at: string;
    }>(`SELECT * FROM guardrail_policies WHERE workspace_id = ?`);

    if (!row) {
      return {
        workspace_id: this.ctx.workspaceId,
        max_daily_budget: 500,
        max_budget_change_pct: 25,
        allowed_account_ids: [],
        naming_pattern: "{YYYYQ}_{CHANNEL}_{OBJECTIVE}_{GEO}_{CREATIVE}",
        mandatory_utm_template:
          "utm_source={channel}&utm_medium=paid_social&utm_campaign={campaign}&utm_content={creative}",
        kill_switch_active: false,
        updated_at: new Date().toISOString(),
      };
    }

    return {
      workspace_id: row.workspace_id,
      max_daily_budget: row.max_daily_budget,
      max_budget_change_pct: row.max_budget_change_pct,
      allowed_account_ids: JSON.parse(row.allowed_account_ids_json || "[]") as string[],
      naming_pattern: row.naming_pattern,
      mandatory_utm_template: row.mandatory_utm_template,
      kill_switch_active: row.kill_switch_active === 1,
      updated_at: row.updated_at,
    };
  }

  async logAudit(entry: {
    action: string;
    resourceType: string;
    resourceId: string;
    summary: string;
    payload?: unknown;
    previousState?: unknown;
  }): Promise<string> {
    const id = createId("aud");
    const actorUserId = this.ctx.userId === "system" ? null : this.ctx.userId;
    await this.insert("audit_logs", {
      id,
      actor_user_id: actorUserId,
      actor_client: this.ctx.actorClient,
      action: entry.action,
      resource_type: entry.resourceType,
      resource_id: entry.resourceId,
      summary: entry.summary,
      payload_json: JSON.stringify(entry.payload ?? {}),
      previous_state_json: entry.previousState === undefined ? null : JSON.stringify(entry.previousState),
    });
    return id;
  }

  buildR2Key(category: "raw" | "creatives" | "uploads", relativePath: string): string {
    const clean = relativePath.replace(/^\/+/, "").replace(/\.\./g, "");
    return `workspaces/${this.ctx.workspaceId}/${category}/${clean}`;
  }

  assertOwnsR2Key(key: string): void {
    const expectedPrefix = `workspaces/${this.ctx.workspaceId}/`;
    if (!key.startsWith(expectedPrefix) || key.includes("..")) {
      throw new AccessDeniedError("Object key does not belong to this workspace");
    }
  }
}
