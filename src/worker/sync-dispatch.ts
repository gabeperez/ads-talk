import { listSyncableConnections, syncConnection } from "../connectors/platform-sync.ts";
import { createId } from "../core/crypto.ts";
import type { EnvBindings } from "../core/types.ts";
import { WorkspaceDB } from "../core/workspace-db.ts";
import { getVault } from "./auth.ts";
import type { SyncWorkflowParams } from "./sync-workflow.ts";

export type SyncTrigger = "cron" | "manual" | "backfill";

export function isoDaysAgo(days: number, from = new Date()): string {
  return new Date(from.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}

// Records a sync_runs row and starts a durable Workflow instance for it. Without the
// Workflow binding (local dev, tests) the sync runs inline so the feature still works.
export async function startConnectionSync(params: {
  env: EnvBindings;
  workspaceId: string;
  connectionId: string;
  trigger: SyncTrigger;
  startDate: string;
  endDate: string;
  waitUntil?: (p: Promise<unknown>) => void;
}): Promise<{ syncRunId: string; mode: "workflow" | "inline" }> {
  const wdb = WorkspaceDB.openSystem(params.env.DB, params.workspaceId, `sync:${params.trigger}`);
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
    await wdb.updateById("sync_runs", syncRunId, { status: "running" });
    try {
      const r = await syncConnection({
        wdb,
        storage: params.env.STORAGE,
        vault: getVault(params.env, params.env.APP_BASE_URL),
        env: params.env,
        connectionId: params.connectionId,
        startDate: params.startDate,
        endDate: params.endDate,
      });
      await wdb.updateById("sync_runs", syncRunId, {
        status: "succeeded",
        rows_upserted: r.rowsUpserted,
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
export const HOURLY_LOOKBACK_DAYS = 3;
export const DEEP_LOOKBACK_DAYS = 28;
export const DEEP_SYNC_UTC_HOUR = 18; // 03:00 JST

export async function dispatchScheduledSyncs(env: EnvBindings, scheduledTime: number): Promise<number> {
  const now = new Date(scheduledTime);
  const deep = now.getUTCHours() === DEEP_SYNC_UTC_HOUR;
  const endDate = now.toISOString().slice(0, 10);
  const startDate = isoDaysAgo(deep ? DEEP_LOOKBACK_DAYS : HOURLY_LOOKBACK_DAYS, now);
  const connections = await listSyncableConnections(env.DB);
  for (const c of connections) {
    try {
      await startConnectionSync({
        env,
        workspaceId: c.workspace_id,
        connectionId: c.id,
        trigger: deep ? "backfill" : "cron",
        startDate,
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
