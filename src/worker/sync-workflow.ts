import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { MissingCredentialsError, syncConnection, UnsupportedChannelError } from "../connectors/platform-sync.ts";
import { PlatformAuthError } from "../connectors/http.ts";
import type { EnvBindings } from "../core/types.ts";
import { WorkspaceDB } from "../core/workspace-db.ts";
import { getVault } from "./auth.ts";
import { syncChunks } from "./sync-dispatch.ts";

export function isPermanentSyncError(err: unknown): boolean {
  return (
    err instanceof PlatformAuthError || err instanceof UnsupportedChannelError || err instanceof MissingCredentialsError
  );
}

export interface SyncWorkflowParams {
  workspaceId: string;
  connectionId: string;
  syncRunId: string;
  startDate: string;
  endDate: string;
}

type Outcome = { ok: true; rowsUpserted: number } | { ok: false; error: string };

// One durable Workflow instance per connection sync. Cloudflare retries each chunk with
// backoff on transient failures (rate limits, 5xx); auth problems stop immediately and
// mark the connection as needing a reconnect.
export class SyncWorkflow extends WorkflowEntrypoint<EnvBindings, SyncWorkflowParams> {
  async run(event: WorkflowEvent<SyncWorkflowParams>, step: WorkflowStep) {
    const p = event.payload;
    const wdb = WorkspaceDB.openSystem(this.env.DB, p.workspaceId, "workflow:sync");
    const chunks = syncChunks(p.startDate, p.endDate);

    await step.do("mark running", async () => {
      await wdb.updateById("sync_runs", p.syncRunId, {
        status: "running",
        heartbeat_at: new Date().toISOString(),
        progress: `0/${chunks.length}`,
      });
    });

    let total = 0;
    let failure: string | null = null;
    for (const [i, chunk] of chunks.entries()) {
      // Permanent failures (expired token, unsupported channel) are returned as a value:
      // a thrown NonRetryableError would end the instance before the final step runs and
      // leave the run stuck at "running". Transient errors are thrown so the step retries.
      let outcome: Outcome;
      try {
        outcome = await step.do(
          `sync ${chunk.start}..${chunk.end}`,
          { retries: { limit: 4, delay: "2 minutes", backoff: "exponential" }, timeout: "10 minutes" },
          async (): Promise<Outcome> => {
            try {
              const r = await syncConnection({
                wdb,
                storage: this.env.STORAGE,
                vault: getVault(this.env),
                env: this.env,
                connectionId: p.connectionId,
                startDate: chunk.start,
                endDate: chunk.end,
              });
              return { ok: true, rowsUpserted: r.rowsUpserted };
            } catch (err) {
              if (isPermanentSyncError(err)) {
                return { ok: false, error: err instanceof Error ? err.message : String(err) };
              }
              throw err;
            }
          },
        );
      } catch (err) {
        outcome = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      if (!outcome.ok) {
        failure = chunks.length > 1 ? `${chunk.start} to ${chunk.end}: ${outcome.error}` : outcome.error;
        break;
      }
      total += outcome.rowsUpserted;
      const done = i + 1;
      const rowsSoFar = total;
      await step.do(`progress ${done}/${chunks.length}`, async () => {
        await wdb.updateById("sync_runs", p.syncRunId, {
          rows_upserted: rowsSoFar,
          heartbeat_at: new Date().toISOString(),
          progress: `${done}/${chunks.length}`,
        });
      });
    }

    const finalError = failure;
    await step.do(finalError ? "mark failed" : "mark succeeded", async () => {
      await wdb.updateById("sync_runs", p.syncRunId, {
        status: finalError ? "failed" : "succeeded",
        rows_upserted: total,
        error: finalError ? finalError.slice(0, 500) : null,
        finished_at: new Date().toISOString(),
      });
    });
    return finalError ? { ok: false, error: finalError, rowsUpserted: total } : { ok: true, rowsUpserted: total };
  }
}
