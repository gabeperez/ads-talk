import { createId } from "../core/crypto.ts";
import type { ChannelId } from "../core/types.ts";
import type { WorkspaceDB } from "../core/workspace-db.ts";
import { SYNC_ENGINE_VERSION } from "./platform-sync.ts";

// Creates or updates a connection keyed by (workspace, channel, account) and keeps its id
// stable across reconnects, so sync history and plans keep pointing at the same row.
export async function saveConnection(
  wdb: WorkspaceDB,
  input: {
    channel: ChannelId | string;
    authMode: string;
    accountId: string;
    accountName: string;
    encryptedRead: string | null;
    encryptedWrite: string | null;
    metadata: Record<string, unknown>;
  },
): Promise<string> {
  // On reconnect, keep what syncs learned about the account (currency, parent name,
  // accepted TikTok metrics); values from the new login win where both exist.
  const existing = await wdb.first<{ metadata_json: string | null }>(
    `SELECT metadata_json FROM connections WHERE workspace_id = ? AND channel = ? AND account_id = ?`,
    input.channel,
    input.accountId.trim(),
  );
  let previous: Record<string, unknown> = {};
  try {
    previous = JSON.parse(existing?.metadata_json || "{}") as Record<string, unknown>;
  } catch {
    previous = {};
  }
  await wdb.upsertRows(
    "connections",
    [
      {
        id: createId("con"),
        channel: input.channel,
        auth_mode: input.authMode,
        status: "connected",
        account_id: input.accountId.trim(),
        account_name: input.accountName.trim(),
        encrypted_read_credentials: input.encryptedRead,
        encrypted_write_credentials: input.encryptedWrite,
        metadata_json: JSON.stringify({ ...previous, ...input.metadata, syncEngine: SYNC_ENGINE_VERSION }),
        last_error: null,
      },
    ],
    ["channel", "account_id"],
    [
      "auth_mode",
      "status",
      "account_name",
      "encrypted_read_credentials",
      "encrypted_write_credentials",
      "metadata_json",
      "last_error",
    ],
  );
  const row = await wdb.first<{ id: string }>(
    `SELECT id FROM connections WHERE workspace_id = ? AND channel = ? AND account_id = ?`,
    input.channel,
    input.accountId.trim(),
  );
  if (!row) throw new Error("Connection save failed");
  return row.id;
}
