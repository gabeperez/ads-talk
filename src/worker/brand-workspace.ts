import { hasLiveSync } from "../connectors/adapters/index.ts";
import { saveConnection } from "../connectors/connections.ts";
import { credentialPurpose } from "../connectors/credentials.ts";
import type { BrandWorkspaceRequest, BrandWorkspaceResponse } from "../core/brand-types.ts";
import { assignBrand, createBrand, deleteBrand, getBrand } from "../core/brands.ts";
import type { EnvelopeVault } from "../core/crypto.ts";
import type { ChannelId, EnvBindings } from "../core/types.ts";
import { WorkspaceDB } from "../core/workspace-db.ts";
import { isoDaysAgo, startConnectionSync } from "./sync-dispatch.ts";

export class BrandWorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrandWorkspaceError";
  }
}

export interface NewWorkspaceParams {
  orgId: string;
  name: string;
  labels: Array<{ name: string; tone: string }>;
  currency: string;
  timezone: string;
  monthlyBudgetTarget?: number;
  targetCpa?: number;
  targetRoas?: number;
}

interface ConnRow {
  id: string;
  channel: ChannelId;
  auth_mode: string;
  account_id: string;
  account_name: string;
  encrypted_read_credentials: string | null;
  encrypted_write_credentials: string | null;
  metadata_json: string | null;
}

// Re-encrypts a credential blob under another workspace's key. Same purpose string, so the
// adapters decrypt it exactly as before.
async function reencrypt(
  vault: EnvelopeVault,
  from: { id: string; wrapped_dek: string; kek_version: string },
  to: { id: string; wrapped_dek: string; kek_version: string },
  ciphertext: string,
  purpose: string,
): Promise<string> {
  const plain = await vault.decryptForWorkspace(from.id, from.wrapped_dek, from.kek_version, ciphertext, purpose);
  return vault.encryptForWorkspace(to.id, to.wrapped_dek, to.kek_version, plain, purpose);
}

// Gives a brand its own workspace: copies its connections (credentials re-encrypted for the
// new workspace) and starts a 365-day backfill for each live one. "move" then removes the
// connections and their synced rows from the source workspace.
export async function createWorkspaceFromBrand(params: {
  env: EnvBindings;
  vault: EnvelopeVault;
  source: WorkspaceDB;
  brandId: string;
  request: BrandWorkspaceRequest;
  createWorkspace: (p: NewWorkspaceParams) => Promise<{ id: string; name: string }>;
  waitUntil?: (p: Promise<unknown>) => void;
}): Promise<BrandWorkspaceResponse> {
  const { env, vault, source } = params;
  const brand = await getBrand(source, params.brandId);
  if (brand.connectionIds.length === 0) throw new BrandWorkspaceError("This brand has no accounts to copy yet.");

  const srcWs = await env.DB.prepare(
    `SELECT id, org_id, currency, timezone, monthly_budget_target, target_cpa, target_roas, wrapped_dek, kek_version
     FROM workspaces WHERE id = ?`,
  )
    .bind(source.workspaceId)
    .first<{
      id: string;
      org_id: string;
      currency: string;
      timezone: string;
      monthly_budget_target: number | null;
      target_cpa: number | null;
      target_roas: number | null;
      wrapped_dek: string;
      kek_version: string;
    }>();
  if (!srcWs) throw new BrandWorkspaceError("Source workspace not found");

  const created = await params.createWorkspace({
    orgId: srcWs.org_id,
    name: (params.request.name ?? brand.name).trim(),
    labels: [{ name: "Brand", tone: "teal" }],
    currency: srcWs.currency,
    timezone: srcWs.timezone,
    monthlyBudgetTarget: srcWs.monthly_budget_target ?? undefined,
    targetCpa: srcWs.target_cpa ?? undefined,
    targetRoas: srcWs.target_roas ?? undefined,
  });
  const target = WorkspaceDB.openSystem(env.DB, created.id, "brand-workspace");
  const targetWs = await target.getWorkspace();
  const newBrand = await createBrand(target, brand.name, brand.color);

  const conns = await source.all<ConnRow>(
    `SELECT id, channel, auth_mode, account_id, account_name, encrypted_read_credentials,
            encrypted_write_credentials, metadata_json
     FROM connections WHERE workspace_id = ? AND brand_id = ?`,
    params.brandId,
  );

  const copied: ConnRow[] = [];
  const skipped: BrandWorkspaceResponse["skippedConnections"] = [];
  const syncRunIds: string[] = [];
  const endDate = new Date().toISOString().slice(0, 10);

  for (const conn of conns) {
    let read: string | null = null;
    let write: string | null = null;
    try {
      if (conn.encrypted_read_credentials) {
        read = await reencrypt(vault, srcWs, targetWs, conn.encrypted_read_credentials, credentialPurpose(conn.channel, "read"));
      }
      if (conn.encrypted_write_credentials) {
        write = await reencrypt(vault, srcWs, targetWs, conn.encrypted_write_credentials, credentialPurpose(conn.channel, "write"));
      }
    } catch {
      skipped.push({ connectionId: conn.id, reason: "Stored credentials could not be read. Reconnect it in the new workspace." });
      continue;
    }
    let metadata: Record<string, unknown> = {};
    try {
      metadata = JSON.parse(conn.metadata_json || "{}") as Record<string, unknown>;
    } catch {
      metadata = {};
    }
    const newId = await saveConnection(target, {
      channel: conn.channel,
      authMode: conn.auth_mode,
      accountId: conn.account_id,
      accountName: conn.account_name,
      encryptedRead: read,
      encryptedWrite: write,
      metadata,
    });
    await assignBrand(target, [newId], newBrand.id);
    copied.push(conn);

    if (read && hasLiveSync(conn.channel)) {
      const run = await startConnectionSync({
        env,
        workspaceId: created.id,
        connectionId: newId,
        trigger: "backfill",
        startDate: isoDaysAgo(364),
        endDate,
        waitUntil: params.waitUntil,
      });
      syncRunIds.push(run.syncRunId);
    }
  }

  if (params.request.mode === "move" && copied.length > 0) {
    for (const conn of copied) {
      await source.run(`DELETE FROM daily_metrics WHERE workspace_id = ? AND account_id = ?`, conn.account_id);
      await source.run(`DELETE FROM audience_breakdowns WHERE workspace_id = ? AND account_id = ?`, conn.account_id);
      await source.run(`DELETE FROM sync_runs WHERE workspace_id = ? AND connection_id = ?`, conn.id);
      await source.deleteById("connections", conn.id);
    }
    if (skipped.length === 0) await deleteBrand(source, params.brandId);
  }

  const summary = `${params.request.mode === "move" ? "Moved" : "Copied"} brand ${brand.name} (${copied.length} accounts) to workspace ${created.name}`;
  await source.logAudit({
    action: "brand.workspace_created",
    resourceType: "brand",
    resourceId: params.brandId,
    summary,
    payload: { workspaceId: created.id, mode: params.request.mode, skipped },
  });
  await target.logAudit({
    action: "brand.workspace_created",
    resourceType: "brand",
    resourceId: newBrand.id,
    summary,
    payload: { sourceWorkspaceId: source.workspaceId, mode: params.request.mode },
  });

  return {
    workspaceId: created.id,
    workspaceName: created.name,
    copiedConnections: copied.length,
    skippedConnections: skipped,
    syncRunIds,
  };
}
