// Account lifecycle helpers: single-use tokens, login throttling, Meta signed_request
// verification, and account / workspace / platform-user deletion.
import { createId, fromBase64Url, hashPassword, randomToken, sha256Hex, timingSafeEqual, toBase64Url } from "../core/crypto.ts";
import { WorkspaceDB } from "../core/workspace-db.ts";

const encoder = new TextEncoder();

// ---------------------------------------------------------------------------
// Meta signed_request (HMAC-SHA256, base64url) per the Data Deletion Callback spec.
// ---------------------------------------------------------------------------
export interface MetaSignedRequestPayload {
  algorithm: string;
  user_id: string;
  issued_at?: number;
  expires?: number;
  [k: string]: unknown;
}

export type SignedRequestResult =
  | { ok: true; payload: MetaSignedRequestPayload }
  | { ok: false; reason: "malformed" | "bad_signature" | "unsupported_algorithm" | "missing_user" };

export async function parseMetaSignedRequest(signedRequest: string | undefined | null, appSecret: string): Promise<SignedRequestResult> {
  if (!signedRequest || typeof signedRequest !== "string") return { ok: false, reason: "malformed" };
  const dot = signedRequest.indexOf(".");
  if (dot <= 0 || dot === signedRequest.length - 1) return { ok: false, reason: "malformed" };
  const encodedSig = signedRequest.slice(0, dot);
  const encodedPayload = signedRequest.slice(dot + 1);
  if (!/^[A-Za-z0-9_\-+/=]+$/.test(encodedSig) || !/^[A-Za-z0-9_\-+/=]+$/.test(encodedPayload)) {
    return { ok: false, reason: "malformed" };
  }

  let payload: MetaSignedRequestPayload;
  try {
    const json = new TextDecoder().decode(fromBase64Url(encodedPayload.replace(/=+$/, "")));
    payload = JSON.parse(json) as MetaSignedRequestPayload;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!payload || typeof payload !== "object") return { ok: false, reason: "malformed" };

  const key = await crypto.subtle.importKey("raw", encoder.encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(encodedPayload))));
  const provided = encodedSig.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  if (!(await timingSafeEqual(expected, provided))) return { ok: false, reason: "bad_signature" };

  if (String(payload.algorithm || "").toUpperCase() !== "HMAC-SHA256") return { ok: false, reason: "unsupported_algorithm" };
  if (payload.user_id === undefined || payload.user_id === null || String(payload.user_id) === "") {
    return { ok: false, reason: "missing_user" };
  }
  return { ok: true, payload: { ...payload, user_id: String(payload.user_id) } };
}

// Builds a signed_request the way Meta does. Used by tests and local callback testing.
export async function buildMetaSignedRequest(payload: Record<string, unknown>, appSecret: string): Promise<string> {
  const encodedPayload = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", encoder.encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(encodedPayload))));
  return `${sig}.${encodedPayload}`;
}

// ---------------------------------------------------------------------------
// Single-use account tokens (password reset, email verification)
// ---------------------------------------------------------------------------
export type AccountTokenPurpose = "password_reset" | "email_verify";

export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
export const EMAIL_VERIFY_TTL_MS = 48 * 60 * 60 * 1000;

export async function issueAccountToken(
  db: D1Database,
  userId: string,
  purpose: AccountTokenPurpose,
  ttlMs: number,
  now = Date.now(),
): Promise<string> {
  const raw = randomToken(32);
  const tokenHash = await sha256Hex(raw);
  // Only the newest link of each kind stays usable.
  await db.batch([
    db.prepare(`DELETE FROM account_tokens WHERE user_id = ? AND purpose = ? AND used_at IS NULL`).bind(userId, purpose),
    db
      .prepare(`INSERT INTO account_tokens (id, user_id, purpose, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)`)
      .bind(createId("atk"), userId, purpose, tokenHash, new Date(now + ttlMs).toISOString()),
  ]);
  return raw;
}

// Atomically marks the token used and returns its user. Returns null if unknown, used, or expired.
export async function consumeAccountToken(
  db: D1Database,
  rawToken: string,
  purpose: AccountTokenPurpose,
  now = Date.now(),
): Promise<string | null> {
  if (!rawToken || rawToken.length > 200) return null;
  const tokenHash = await sha256Hex(rawToken);
  const nowIso = new Date(now).toISOString();
  const row = await db
    .prepare(
      `UPDATE account_tokens SET used_at = ?
       WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?
       RETURNING user_id`,
    )
    .bind(nowIso, tokenHash, purpose, nowIso)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

// ---------------------------------------------------------------------------
// Login hardening
// ---------------------------------------------------------------------------
let dummyHashPromise: Promise<string> | null = null;

// A real PBKDF2 hash so verifying against it costs the same as verifying a real account.
export function getDummyPasswordHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomToken(18));
  return dummyHashPromise;
}

export const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_FAILURES_BEFORE_CAPTCHA = 5;

export async function getLoginFailureCount(db: D1Database, email: string, now = Date.now()): Promise<number> {
  const keyHash = await sha256Hex(`login:${email}`);
  const row = await db
    .prepare(`SELECT failures, window_started_at FROM login_attempts WHERE key_hash = ?`)
    .bind(keyHash)
    .first<{ failures: number; window_started_at: string }>();
  if (!row) return 0;
  if (Date.parse(row.window_started_at) + LOGIN_FAILURE_WINDOW_MS < now) return 0;
  return row.failures;
}

export async function recordLoginFailure(db: D1Database, email: string, now = Date.now()): Promise<void> {
  const keyHash = await sha256Hex(`login:${email}`);
  const nowIso = new Date(now).toISOString();
  const windowFloor = new Date(now - LOGIN_FAILURE_WINDOW_MS).toISOString();
  await db
    .prepare(
      `INSERT INTO login_attempts (key_hash, failures, window_started_at) VALUES (?, 1, ?)
       ON CONFLICT(key_hash) DO UPDATE SET
         failures = CASE WHEN login_attempts.window_started_at < ? THEN 1 ELSE login_attempts.failures + 1 END,
         window_started_at = CASE WHEN login_attempts.window_started_at < ? THEN excluded.window_started_at ELSE login_attempts.window_started_at END`,
    )
    .bind(keyHash, nowIso, windowFloor, windowFloor)
    .run();
}

export async function clearLoginFailures(db: D1Database, email: string): Promise<void> {
  const keyHash = await sha256Hex(`login:${email}`);
  await db.prepare(`DELETE FROM login_attempts WHERE key_hash = ?`).bind(keyHash).run();
}

// ---------------------------------------------------------------------------
// Deletion
// ---------------------------------------------------------------------------
export interface DeletionEnv {
  DB: D1Database;
  STORAGE?: R2Bucket;
  WORKSPACE_AGENT?: DurableObjectNamespace;
}

type WaitUntil = (p: Promise<unknown>) => void;

const R2_DELETE_BATCH = 1000;

// Deletes every R2 object under a prefix in pages of up to 1000 keys. The first page runs
// inline; the rest go to waitUntil so a large workspace does not hold the request open.
export async function deleteR2Prefix(storage: R2Bucket | undefined, prefix: string, waitUntil?: WaitUntil): Promise<number> {
  if (!storage) return 0;
  // Each page lists from the start of the prefix again: the previous page is already deleted,
  // so no cursor is needed and none can go stale.
  const page = async () => {
    const listed = await storage.list({ prefix, limit: R2_DELETE_BATCH });
    const keys = listed.objects.map((o) => o.key);
    if (keys.length > 0) await storage.delete(keys);
    return { deleted: keys.length, more: listed.truncated && keys.length > 0 };
  };
  const first = await page();
  if (first.more) {
    const rest = (async () => {
      let more = true;
      while (more) more = (await page()).more;
    })().catch((err) => console.error(JSON.stringify({ level: "error", message: "R2 prefix purge failed", prefix, error: String(err) })));
    if (waitUntil) waitUntil(rest);
    else await rest;
  }
  return first.deleted;
}

// Removes a workspace, everything that cascades from it in D1, and its R2 prefix.
// Every table holding workspace-scoped rows. Deleted explicitly (children first) rather than
// relying on ON DELETE CASCADE, so deletion does not depend on foreign key enforcement.
export const WORKSPACE_SCOPED_TABLES = [
  "daily_metrics",
  "audience_breakdowns",
  "creative_assets",
  "ad_groups",
  "campaigns",
  "campaign_plans",
  "sync_runs",
  "dashboards",
  "connections",
  "brands",
  "byok_keys",
  "guardrail_policies",
  "alert_configs",
  "audit_logs",
  "platform_oauth_states",
  "platform_oauth_pending",
  "workspace_members",
] as const;

export async function deleteWorkspaceCompletely(env: DeletionEnv, workspaceId: string, waitUntil?: WaitUntil): Promise<void> {
  if (!/^[A-Za-z0-9_-]+$/.test(workspaceId)) throw new Error("Invalid workspace id");
  const db = env.DB;
  const existing = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all<{ name: string }>();
  const present = new Set((existing.results ?? []).map((r) => r.name));
  const stmts = WORKSPACE_SCOPED_TABLES.filter((t) => present.has(t)).map((t) =>
    db.prepare(`DELETE FROM ${t} WHERE workspace_id = ?`).bind(workspaceId),
  );
  stmts.push(db.prepare(`DELETE FROM workspaces WHERE id = ?`).bind(workspaceId));
  await db.batch(stmts);
  // Copilot chat history and alerts live in the workspace's Durable Object storage.
  if (env.WORKSPACE_AGENT) {
    try {
      const stub = env.WORKSPACE_AGENT.get(env.WORKSPACE_AGENT.idFromName(workspaceId));
      await stub.fetch("https://do/purge", { method: "POST" });
    } catch (err) {
      console.error(JSON.stringify({ level: "error", message: "workspace agent purge failed", workspaceId, error: String(err) }));
    }
  }
  await deleteR2Prefix(env.STORAGE, `workspaces/${workspaceId}/`, waitUntil);
  console.log(JSON.stringify({ level: "info", message: "workspace deleted", workspaceId }));
}

export interface AccountDeletionSummary {
  deletedWorkspaceIds: string[];
  leftWorkspaceIds: string[];
}

// Deletes a user's account. Workspaces where they are the only owner are deleted outright;
// in other workspaces their membership is removed and the removal is audit-logged. The users
// row becomes an anonymous tombstone so audit history in surviving workspaces keeps its
// foreign keys while the email, name, and password are gone.
export async function deleteUserAccount(env: DeletionEnv, userId: string, waitUntil?: WaitUntil): Promise<AccountDeletionSummary> {
  const db = env.DB;
  const memberships = await db
    .prepare(
      `SELECT wm.workspace_id, wm.role,
              (SELECT COUNT(*) FROM workspace_members o
                 WHERE o.workspace_id = wm.workspace_id AND o.role = 'owner' AND o.user_id != wm.user_id) AS other_owners
       FROM workspace_members wm WHERE wm.user_id = ?`,
    )
    .bind(userId)
    .all<{ workspace_id: string; role: string; other_owners: number }>();

  const deletedWorkspaceIds: string[] = [];
  const leftWorkspaceIds: string[] = [];
  for (const m of memberships.results ?? []) {
    if (m.role === "owner" && Number(m.other_owners) === 0) {
      await deleteWorkspaceCompletely(env, m.workspace_id, waitUntil);
      deletedWorkspaceIds.push(m.workspace_id);
    } else {
      leftWorkspaceIds.push(m.workspace_id);
    }
  }

  const nowIso = new Date().toISOString();
  await db.batch([
    db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId),
    db.prepare(`DELETE FROM workspace_members WHERE user_id = ?`).bind(userId),
    db.prepare(`DELETE FROM mcp_oauth_tokens WHERE user_id = ?`).bind(userId),
    db.prepare(`DELETE FROM mcp_oauth_codes WHERE user_id = ?`).bind(userId),
    db.prepare(`DELETE FROM platform_oauth_states WHERE user_id = ?`).bind(userId),
    db.prepare(`DELETE FROM platform_oauth_pending WHERE user_id = ?`).bind(userId),
    db.prepare(`DELETE FROM account_tokens WHERE user_id = ?`).bind(userId),
    db.prepare(`UPDATE team_invites SET revoked_at = ? WHERE invited_by = ? AND accepted_at IS NULL AND revoked_at IS NULL`).bind(nowIso, userId),
  ]);

  // Organizations they own: drop empty ones, hand the rest to a remaining owner or admin.
  const orgs = await db.prepare(`SELECT id FROM organizations WHERE owner_user_id = ?`).bind(userId).all<{ id: string }>();
  for (const org of orgs.results ?? []) {
    const successor = await db
      .prepare(
        `SELECT wm.user_id FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
         WHERE w.org_id = ? AND wm.role IN ('owner', 'admin')
         ORDER BY CASE wm.role WHEN 'owner' THEN 0 ELSE 1 END, wm.created_at ASC LIMIT 1`,
      )
      .bind(org.id)
      .first<{ user_id: string }>();
    const remaining = await db.prepare(`SELECT COUNT(*) AS cnt FROM workspaces WHERE org_id = ?`).bind(org.id).first<{ cnt: number }>();
    if (Number(remaining?.cnt || 0) === 0) {
      await db.prepare(`DELETE FROM organizations WHERE id = ?`).bind(org.id).run();
    } else if (successor) {
      await db.prepare(`UPDATE organizations SET owner_user_id = ? WHERE id = ?`).bind(successor.user_id, org.id).run();
    }
  }

  for (const wsId of leftWorkspaceIds) {
    const wdb = WorkspaceDB.openSystem(db, wsId, "account_deletion");
    await wdb.logAudit({
      action: "team.member_account_deleted",
      resourceType: "workspace_member",
      resourceId: userId,
      summary: `A member deleted their Ads Talk account. Their access, MCP tokens, and sessions were removed.`,
    });
    if (env.WORKSPACE_AGENT) {
      try {
        const stub = env.WORKSPACE_AGENT.get(env.WORKSPACE_AGENT.idFromName(wsId));
        await stub.fetch("https://do/revoke-user", { method: "POST", body: JSON.stringify({ userId }) });
      } catch (err) {
        console.error(JSON.stringify({ level: "error", message: "agent revoke failed", workspaceId: wsId, error: String(err) }));
      }
    }
  }

  await db
    .prepare(
      `UPDATE users SET email = ?, display_name = 'Deleted user', password_hash = '!',
              email_verified_at = NULL, deleted_at = ? WHERE id = ?`,
    )
    .bind(`deleted+${userId}@deleted.invalid`, nowIso, userId)
    .run();

  return { deletedWorkspaceIds, leftWorkspaceIds };
}

// Deletes every connection (and its encrypted credentials) that a platform user authorized.
export async function deleteConnectionsForPlatformUser(
  db: D1Database,
  provider: string,
  platformUserId: string,
  reason: string,
): Promise<number> {
  const rows = await db
    .prepare(
      `SELECT id, workspace_id, channel, account_name FROM connections
       WHERE json_extract(metadata_json, '$.provider') = ?
         AND CAST(json_extract(metadata_json, '$.platformUserId') AS TEXT) = ?`,
    )
    .bind(provider, platformUserId)
    .all<{ id: string; workspace_id: string; channel: string; account_name: string }>();

  for (const conn of rows.results ?? []) {
    const wdb = WorkspaceDB.openSystem(db, conn.workspace_id, `${provider}_callback`);
    await db.batch([
      db.prepare(`DELETE FROM sync_runs WHERE workspace_id = ? AND connection_id = ?`).bind(conn.workspace_id, conn.id),
      db.prepare(`DELETE FROM connections WHERE workspace_id = ? AND id = ?`).bind(conn.workspace_id, conn.id),
    ]);
    await wdb.logAudit({
      action: "connection.removed_by_platform",
      resourceType: "connection",
      resourceId: conn.id,
      summary: `Removed ${conn.channel} (${conn.account_name}) and its encrypted credentials: ${reason}`,
    });
  }
  return rows.results?.length ?? 0;
}
