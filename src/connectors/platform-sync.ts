import type { EnvelopeVault } from "../core/crypto.ts";
import type { ChannelId, EnvBindings } from "../core/types.ts";
import type { WorkspaceDB } from "../core/workspace-db.ts";
import { getAdapter, hasLiveSync } from "./adapters/index.ts";
import { loadFreshCredentials } from "./credentials.ts";
import { PlatformAuthError, PlatformRateLimitError } from "./http.ts";
import { archiveRawJson } from "./store.ts";

export interface SyncResult {
  channel: ChannelId;
  accountId: string;
  rawR2Keys: string[];
  rowsUpserted: number;
  creativesMirrored: number;
  breakdownsUpserted: number;
  syncedAt: string;
  note?: string;
}

export class UnsupportedChannelError extends Error {
  constructor(channel: string) {
    super(`${channel} has no live API sync yet. Upload a CSV or forward reports to the workspace drop address.`);
    this.name = "UnsupportedChannelError";
  }
}

export class MissingCredentialsError extends Error {
  constructor(channel: string) {
    super(`${channel} connection has no stored credentials. Reconnect the account.`);
    this.name = "MissingCredentialsError";
  }
}

interface ConnectionRow {
  id: string;
  channel: ChannelId;
  auth_mode: string;
  account_id: string;
  account_name: string;
  encrypted_read_credentials: string | null;
  metadata_json: string;
}

export async function syncConnection(params: {
  wdb: WorkspaceDB;
  storage: R2Bucket;
  vault: EnvelopeVault;
  env: EnvBindings;
  connectionId: string;
  startDate: string;
  endDate: string;
}): Promise<SyncResult> {
  const conn = await params.wdb.first<ConnectionRow>(
    `SELECT id, channel, auth_mode, account_id, account_name, encrypted_read_credentials, metadata_json
     FROM connections WHERE workspace_id = ? AND id = ?`,
    params.connectionId,
  );
  if (!conn) throw new Error("Connection not found in this workspace");

  const adapter = getAdapter(conn.channel);
  if (!adapter) throw new UnsupportedChannelError(conn.channel);
  if (!conn.encrypted_read_credentials) throw new MissingCredentialsError(conn.channel);

  const ws = await params.wdb.getWorkspace();
  const syncedAt = new Date().toISOString();
  const rawR2Keys: string[] = [];

  try {
    const credentials = await loadFreshCredentials({
      wdb: params.wdb,
      vault: params.vault,
      env: params.env,
      connectionId: conn.id,
      channel: conn.channel,
      kind: "read",
      ciphertext: conn.encrypted_read_credentials,
    });

    const result = await adapter.sync({
      wdb: params.wdb,
      storage: params.storage,
      env: params.env,
      connection: {
        id: conn.id,
        channel: conn.channel,
        authMode: conn.auth_mode,
        accountId: conn.account_id,
        accountName: conn.account_name,
        metadata: JSON.parse(conn.metadata_json || "{}") as Record<string, unknown>,
      },
      credentials,
      startDate: params.startDate,
      endDate: params.endDate,
      currency: ws.currency,
      archive: async (label, payload) => {
        const key = await archiveRawJson(params.wdb, params.storage, conn.channel, conn.account_id, label, payload);
        rawR2Keys.push(key);
        return key;
      },
    });

    await params.wdb.updateById("connections", conn.id, {
      last_synced_at: syncedAt,
      last_error: null,
      status: "connected",
    });
    await params.wdb.logAudit({
      action: "connector.synced",
      resourceType: "connection",
      resourceId: conn.id,
      summary: `Synced ${conn.channel} ${params.startDate} to ${params.endDate} (${result.rowsUpserted} metric rows, ${result.creativesMirrored} thumbnails)`,
      payload: { rawR2Keys, ...result },
    });

    return {
      channel: conn.channel,
      accountId: conn.account_id,
      rawR2Keys,
      rowsUpserted: result.rowsUpserted,
      creativesMirrored: result.creativesMirrored,
      breakdownsUpserted: result.breakdownsUpserted ?? 0,
      syncedAt,
      note: result.note,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown sync error";
    // Rate limits are transient: keep the connection healthy and let the retry handle it.
    const status =
      err instanceof PlatformAuthError ? "needs_reauth" : err instanceof PlatformRateLimitError ? "connected" : "error";
    await params.wdb.updateById("connections", conn.id, {
      last_error: message.slice(0, 500),
      status,
    });
    throw err;
  }
}

// Connections the hourly cron should sync: live adapter, stored credentials, and not
// waiting on the user to reconnect.
export async function listSyncableConnections(
  db: D1Database,
): Promise<Array<{ id: string; workspace_id: string; channel: ChannelId; metadata_json: string }>> {
  const rows = await db
    .prepare(
      `SELECT id, workspace_id, channel, metadata_json FROM connections
       WHERE encrypted_read_credentials IS NOT NULL AND status IN ('connected', 'error')`,
    )
    .all<{ id: string; workspace_id: string; channel: ChannelId; metadata_json: string }>();
  return (rows.results ?? []).filter((r) => hasLiveSync(r.channel));
}

// Bumped when stored rows change shape. Connections below it get one full re-pull.
export const SYNC_ENGINE_VERSION = 2;

export function needsEngineBackfill(metadataJson: string | null): boolean {
  try {
    const meta = JSON.parse(metadataJson || "{}") as { syncEngine?: number };
    return (meta.syncEngine ?? 1) < SYNC_ENGINE_VERSION;
  } catch {
    return true;
  }
}
