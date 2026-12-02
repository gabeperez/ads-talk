import {
  listSyncableConnections,
  needsEngineBackfill,
  SYNC_ENGINE_VERSION,
  syncConnection,
} from "../connectors/platform-sync.ts";
import { chunkDateRange } from "../connectors/store.ts";
import { createId } from "../core/crypto.ts";
import { DEEP_LOOKBACK_DAYS, DEEP_SYNC_UTC_HOUR, HOURLY_LOOKBACK_DAYS } from "../core/sync-schedule.ts";
import type { EnvBindings } from "../core/types.ts";
import { WorkspaceDB } from "../core/workspace-db.ts";
import { getVault } from "./auth.ts";
import type { SyncWorkflowParams } from "./sync-workflow.ts";

export type SyncTrigger = "cron" | "manual" | "backfill";

// Each Workflow step syncs at most this many days, so a 365-day backfill becomes ~12 small
// steps that each fit the step timeout and the per-invocation subrequest budget.
export const SYNC_CHUNK_DAYS = 31;

// Newest chunk first, so recent numbers appear on the dashboard before old history.
export function syncChunks(startDate: string, endDate: string): Array<{ start: string; end: string }> {
  return chunkDateRange(startDate, endDate, SYNC_CHUNK_DAYS).reverse();
}

export function isoDaysAgo(days: number, from = new Date()): string {
  return new Date(from.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}

// Records a sync_runs row and starts a durable Workflow instance for it. Without the
// Workflow binding (local dev, tests) the sync runs inline so the feature still works.
// A queued/running run with no heartbeat for this long was lost (instance evicted, deploy
// mid-run). It is reported as failed and no longer blocks new runs.
export const SYNC_STALE_MS = 30 * 60 * 1000;

export interface SyncRunSummary {
  id: string;
  connection_id: string;
  trigger: string;
  status: string;
  start_date: string;
  end_date: string;
  rows_upserted: number;
  progress: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

function isActive(run: { status: string; created_at: string; heartbeat_at?: string | null }, now = Date.now()): boolean {
  if (run.status !== "queued" && run.status !== "running") return false;
  const last = Date.parse(run.heartbeat_at || run.created_at);
  return now - last < SYNC_STALE_MS;
}

// Latest run per connection, with lost runs reported as failed.
export async function loadLatestSyncRuns(wdb: WorkspaceDB): Promise<Map<string, SyncRunSummary>> {
  const rows = await wdb.all<SyncRunSummary & { heartbeat_at: string | null }>(
    `SELECT r.id, r.connection_id, r.trigger, r.status, r.start_date, r.end_date, r.rows_upserted,
            r.progress, r.error, r.created_at, r.finished_at, r.heartbeat_at
     FROM sync_runs r
     WHERE r.workspace_id = ? AND r.created_at = (
       SELECT MAX(r2.created_at) FROM sync_runs r2
       WHERE r2.workspace_id = r.workspace_id AND r2.connection_id = r.connection_id
     )`,
  );
  const out = new Map<string, SyncRunSummary>();
  for (const { heartbeat_at, ...r } of rows) {
    const lost = (r.status === "queued" || r.status === "running") && !isActive({ ...r, heartbeat_at });
    out.set(r.connection_id, lost ? { ...r, status: "failed", error: "Sync did not finish. Try again." } : r);
  }
  return out;
}

export async function startConnectionSync(params: {
  env: EnvBindings;
  workspaceId: string;
  connectionId: string;
  trigger: SyncTrigger;
  startDate: string;
  endDate: string;
  waitUntil?: (p: Promise<unknown>) => void;
}): Promise<{ syncRunId: string; mode: "workflow" | "inline" | "existing" }> {
  const wdb = WorkspaceDB.openSystem(params.env.DB, params.workspaceId, `sync:${params.trigger}`);

  // One active run per connection. A new request whose window the active run already
  // covers reuses it; otherwise (for example a 365-day backfill requested while an hourly
  // 3-day pass is running) a second run starts. Upserts make overlapping runs safe.
  const active = await wdb.all<{ id: string; status: string; created_at: string; heartbeat_at: string | null; start_date: string; end_date: string }>(
    `SELECT id, status, created_at, heartbeat_at, start_date, end_date FROM sync_runs
     WHERE workspace_id = ? AND connection_id = ? AND status IN ('queued', 'running')
     ORDER BY created_at DESC LIMIT 5`,
    params.connectionId,
  );
  const covering = active.find(
    (r) => isActive(r) && r.start_date <= params.startDate && r.end_date >= params.endDate,
  );
  if (covering) return { syncRunId: covering.id, mode: "existing" };

  const syncRunId = createId("syn");
  await wdb.insert("sync_runs", {
    id: syncRunId,
    connection_id: params.connectionId,
    trigger: params.trigger,
    status: "queued",
    start_date: params.startDate,
    end_date: params.endDate,
  });

  const payload: SyncWorkflowParams = {
    workspaceId: params.workspaceId,
    connectionId: params.connectionId,
    syncRunId,
    startDate: params.startDate,
    endDate: params.endDate,
  };

  if (params.env.SYNC_WORKFLOW) {
    const instance = await params.env.SYNC_WORKFLOW.create({ id: syncRunId, params: payload });
    await wdb.updateById("sync_runs", syncRunId, { workflow_instance_id: instance.id });
    return { syncRunId, mode: "workflow" };
  }

  const run = (async () => {
    const chunks = syncChunks(params.startDate, params.endDate);
    await wdb.updateById("sync_runs", syncRunId, { status: "running", heartbeat_at: new Date().toISOString() });
    try {
      let total = 0;
      for (const [i, chunk] of chunks.entries()) {
        const r = await syncConnection({
          wdb,
          storage: params.env.STORAGE,
          vault: getVault(params.env, params.env.APP_BASE_URL),
          env: params.env,
          connectionId: params.connectionId,
          startDate: chunk.start,
          endDate: chunk.end,
        });
        total += r.rowsUpserted;
        await wdb.updateById("sync_runs", syncRunId, {
          rows_upserted: total,
          heartbeat_at: new Date().toISOString(),
          progress: `${i + 1}/${chunks.length}`,
        });
      }
      await wdb.updateById("sync_runs", syncRunId, {
        status: "succeeded",
        rows_upserted: total,
        finished_at: new Date().toISOString(),
      });
    } catch (err) {
      await wdb.updateById("sync_runs", syncRunId, {
        status: "failed",
        error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
        finished_at: new Date().toISOString(),
      });
    }
  })();
  if (params.waitUntil) params.waitUntil(run);
  else await run;
  return { syncRunId, mode: "inline" };
}

// Hourly cron: re-pull the trailing window so late-arriving conversions settle.
// Once a day (at DEEP_SYNC_UTC_HOUR) pull 28 days to catch attribution restatements.
export { DEEP_LOOKBACK_DAYS, DEEP_SYNC_UTC_HOUR, HOURLY_LOOKBACK_DAYS } from "../core/sync-schedule.ts";

export async function dispatchScheduledSyncs(env: EnvBindings, scheduledTime: number): Promise<number> {
  const now = new Date(scheduledTime);
  const deep = now.getUTCHours() === DEEP_SYNC_UTC_HOUR;
  const endDate = now.toISOString().slice(0, 10);
  const startDate = isoDaysAgo(deep ? DEEP_LOOKBACK_DAYS : HOURLY_LOOKBACK_DAYS, now);
  const connections = await listSyncableConnections(env.DB);
  for (const c of connections) {
    // Skip while any run for this connection is still active, so a slow backfill never
    // piles up hourly runs behind it.
    const busy = await env.DB.prepare(
      `SELECT created_at, heartbeat_at, status FROM sync_runs
       WHERE workspace_id = ? AND connection_id = ? AND status IN ('queued', 'running')
       ORDER BY created_at DESC LIMIT 1`,
    )
      .bind(c.workspace_id, c.id)
      .first<{ created_at: string; heartbeat_at: string | null; status: string }>();
    if (busy && isActive(busy, now.getTime())) continue;
    // Connections synced by an older engine get one 365-day re-pull (their old rows were
    // removed by migration 0009).
    const upgrade = needsEngineBackfill(c.metadata_json);
    try {
      // Flag first so an adapter that rewrites metadata during the run keeps it.
      if (upgrade) {
        const meta = JSON.parse(c.metadata_json || "{}") as Record<string, unknown>;
        await env.DB.prepare(`UPDATE connections SET metadata_json = ? WHERE id = ? AND workspace_id = ?`)
          .bind(JSON.stringify({ ...meta, syncEngine: SYNC_ENGINE_VERSION }), c.id, c.workspace_id)
          .run();
      }
      await startConnectionSync({
        env,
        workspaceId: c.workspace_id,
        connectionId: c.id,
        trigger: deep || upgrade ? "backfill" : "cron",
        startDate: upgrade ? isoDaysAgo(364, now) : startDate,
        endDate,
      });
    } catch (err) {
      console.error(
        JSON.stringify({ level: "error", message: "sync dispatch failed", connectionId: c.id, error: String(err) }),
      );
    }
  }
  return connections.length;
}
