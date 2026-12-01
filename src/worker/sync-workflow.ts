import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { MissingCredentialsError, syncConnection, UnsupportedChannelError } from "../connectors/platform-sync.ts";
import { PlatformAuthError } from "../connectors/http.ts";
import type { EnvBindings } from "../core/types.ts";
import { WorkspaceDB } from "../core/workspace-db.ts";
import { getVault } from "./auth.ts";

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

// One durable Workflow instance per connection sync. Cloudflare retries the sync step
// with backoff on transient failures (rate limits, 5xx); auth problems stop immediately
// and mark the connection as needing a reconnect.
export class SyncWorkflow extends WorkflowEntrypoint<EnvBindings, SyncWorkflowParams> {
  async run(event: WorkflowEvent<SyncWorkflowParams>, step: WorkflowStep) {
    const p = event.payload;
    const wdb = WorkspaceDB.openSystem(this.env.DB, p.workspaceId, "workflow:sync");

    await step.do("mark running", async () => {
      await wdb.updateById("sync_runs", p.syncRunId, { status: "running" });
    });

    // Permanent failures (expired token, unsupported channel) are returned as a value rather
    // than thrown: a thrown NonRetryableError ends the instance before any later step runs,
    // which would leave the sync run stuck at "running". Transient errors are thrown so
    // Cloudflare retries them with backoff.
    type Outcome =
      | { ok: true; rowsUpserted: number; creativesMirrored: number }
      | { ok: false; error: string };
    let outcome: Outcome;
    try {
      outcome = await step.do(
        "sync connection",
        { retries: { limit: 4, delay: "2 minutes", backoff: "exponential" }, timeout: "10 minutes" },
        async (): Promise<Outcome> => {
          try {
            const r = await syncConnection({
              wdb,
              storage: this.env.STORAGE,
              vault: getVault(this.env),
              env: this.env,
              connectionId: p.connectionId,
              startDate: p.startDate,
              endDate: p.endDate,
            });
            return { ok: true, rowsUpserted: r.rowsUpserted, creativesMirrored: r.creativesMirrored };
          } catch (err) {
            if (isPermanentSyncError(err)) {
              return { ok: false, error: err instanceof Error ? err.message : String(err) };
            }
            throw err;
          }
        },
      );
    } catch (err) {
      // Retries exhausted on a transient error.
      outcome = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    await step.do(outcome.ok ? "mark succeeded" : "mark failed", async () => {
      await wdb.updateById("sync_runs", p.syncRunId, {
        status: outcome.ok ? "succeeded" : "failed",
        rows_upserted: outcome.ok ? outcome.rowsUpserted : 0,
        error: outcome.ok ? null : outcome.error.slice(0, 500),
        finished_at: new Date().toISOString(),
      });
    });
    return outcome;
  }
}
