import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { MissingCredentialsError, syncConnection, UnsupportedChannelError } from "../connectors/platform-sync.ts";
import { PlatformAuthError } from "../connectors/http.ts";
import type { EnvBindings } from "../core/types.ts";
import { WorkspaceDB } from "../core/workspace-db.ts";
import { getVault } from "./auth.ts";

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

    try {
      const result = await step.do(
        "sync connection",
        { retries: { limit: 4, delay: "2 minutes", backoff: "exponential" }, timeout: "10 minutes" },
        async () => {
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
            return { rowsUpserted: r.rowsUpserted, creativesMirrored: r.creativesMirrored };
          } catch (err) {
            if (
              err instanceof PlatformAuthError ||
              err instanceof UnsupportedChannelError ||
              err instanceof MissingCredentialsError
            ) {
              throw new NonRetryableError(err.message, err.name);
            }
            throw err;
          }
        },
      );

      await step.do("mark succeeded", async () => {
        await wdb.updateById("sync_runs", p.syncRunId, {
          status: "succeeded",
          rows_upserted: result.rowsUpserted,
          finished_at: new Date().toISOString(),
        });
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await step.do("mark failed", async () => {
        await wdb.updateById("sync_runs", p.syncRunId, {
          status: "failed",
          error: message.slice(0, 500),
          finished_at: new Date().toISOString(),
        });
      });
      throw err;
    }
  }
}
