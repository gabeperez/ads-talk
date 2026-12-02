import { Hono } from "hono";
import { z } from "zod";
import { CONNECTOR_CATALOG, getConnectorMeta } from "../connectors/base.ts";
import { executeApprovedPlanPaused } from "../connectors/campaign-executor.ts";
import { ingestCsvPayload } from "../connectors/csv-ingester.ts";
import { syncConnection, syncWorkspaceConnections } from "../connectors/platform-sync.ts";
import { tagCreativeAsset } from "../core/creative-tagger.ts";
import {
  createId,
  hashPassword,
  randomToken,
  sha256Hex,
  verifyPassword,
} from "../core/crypto.ts";
import { composeDashboardFromPrompt, DashboardSpecSchema } from "../core/dashboard-spec.ts";
import { buildApprovalDiff, CampaignSpecSchema, evaluateGuardrails } from "../core/guardrails.ts";
import {
  detectThreeDayFatigue,
  explainMetricChange,
  getAudienceBreakdowns,
  getTopCreatives,
  querySemanticMetrics,
} from "../core/semantic.ts";
import { ensureD1Schema } from "../core/schema-bootstrap.ts";
import type { ChannelId, EnvBindings, WorkspaceLabel, WorkspaceRole } from "../core/types.ts";
import { AccessDeniedError, NotFoundError, WorkspaceDB } from "../core/workspace-db.ts";
import {
  buildSessionCookie,
  clearSessionCookie,
  csrfOriginCheck,
  getSessionUser,
  getVault,
  openWorkspaceForUser,
  requireUser,
  securityHeadersMiddleware,
  verifyTurnstile,
} from "./auth.ts";
import { handleInboundEmail } from "./email-handler.ts";
import {
  getBaseUrl,
  handleAuthorizationServerMetadata,
  handleMcpRpc,
  handleOAuthAuthorizeGet,
  handleOAuthAuthorizePost,
  handleOAuthRegister,
  handleOAuthToken,
  handleProtectedResourceMetadata,
} from "./mcp-server.ts";
import {
  getOAuthProvidersStatus,
  handleConfirmPendingOAuthSelection,
  handleGetPendingOAuthSelection,
  handlePlatformOAuthCallback,
  handlePlatformOAuthStart,
} from "./platform-oauth.ts";
import { WorkspaceAgent } from "./workspace-agent.ts";

export { WorkspaceAgent };

export const app = new Hono<{ Bindings: EnvBindings }>();

// Enforce canonical HTTPS + non-www redirect if an HTTP or www request reaches the Worker directly.
app.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (!isLocal) {
    const isHttp = url.protocol === "http:";
    const isWww = url.hostname === "www.ads.gabe.social";
    if (isHttp || isWww) {
      url.protocol = "https:";
      if (isWww) url.hostname = "ads.gabe.social";
      return c.redirect(url.toString(), 301);
    }
  }
  return next();
});

app.use("*", securityHeadersMiddleware);
app.use("*", csrfOriginCheck);
app.use("*", async (c, next) => {
  if (c.env.DB) {
    await ensureD1Schema(c.env.DB);
  }
  return next();
});

app.onError((err, c) => {
  if (err instanceof AccessDeniedError) {
    return c.json({ error: err.message }, 403);
  }
  if (err instanceof NotFoundError) {
    return c.json({ error: err.message }, 404);
  }
  if (err instanceof z.ZodError) {
    return c.json({ error: "Validation failed", details: err.flatten() }, 400);
  }
  console.error(JSON.stringify({ level: "error", message: err.message }));
  return c.json({ error: err.message || "Internal server error" }, 500);
});

// ---------------------------------------------------------------------------
// 1. OAuth 2.1 Discovery & Remote MCP Server (Claude, ChatGPT, Gemini CLI)
// ---------------------------------------------------------------------------
app.get("/.well-known/oauth-protected-resource", handleProtectedResourceMetadata);
app.get("/.well-known/oauth-authorization-server", handleAuthorizationServerMetadata);
app.post("/oauth/register", handleOAuthRegister);
app.get("/oauth/authorize", handleOAuthAuthorizeGet);
app.post("/oauth/authorize", handleOAuthAuthorizePost);
app.post("/oauth/token", handleOAuthToken);
app.post("/mcp", handleMcpRpc);

// ---------------------------------------------------------------------------
// 2. Public Config, Health & Legal Callbacks (Meta Data Deletion)
// ---------------------------------------------------------------------------
app.get("/api/health", (c) => c.json({ ok: true, service: "ads-talk", version: "1.0.0" }));

app.get("/api/config", (c) => {
  return c.json({
    appName: "Ads Talk",
    appMode: c.env.APP_MODE || "self_hosted",
    allowPublicSignup: (c.env.ALLOW_PUBLIC_SIGNUP ?? "true") !== "false",
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || null,
    ingestEmailDomain: c.env.INGEST_EMAIL_DOMAIN || "ingest.gabe.social",
    mcpEndpoint: `${getBaseUrl(c)}/mcp`,
    connectors: CONNECTOR_CATALOG,
  });
});

// Meta App Review required Data Deletion Callback
app.post("/api/legal/meta-data-deletion", async (c) => {
  const confirmationCode = `del_${randomToken(12)}`;
  const base = getBaseUrl(c);
  return c.json({
    url: `${base}/data-deletion?code=${confirmationCode}`,
    confirmation_code: confirmationCode,
  });
});

// ---------------------------------------------------------------------------
// 3. Authentication (Signup, Login, Logout, Current User)
// ---------------------------------------------------------------------------
const SignupSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(8).max(128),
  displayName: z.string().min(1).max(80),
  orgName: z.string().min(1).max(80).optional(),
  firstWorkspaceName: z.string().min(1).max(80).optional(),
  firstWorkspaceLabel: z.string().max(32).optional(),
  currency: z.string().length(3).default("USD"),
  timezone: z.string().min(2).max(60).default("UTC"),
  inviteToken: z.string().optional(),
  turnstileToken: z.string().optional(),
});

app.post("/api/auth/signup", async (c) => {
  const body = SignupSchema.parse(await c.req.json());
  const email = body.email.trim().toLowerCase();

  const publicAllowed = (c.env.ALLOW_PUBLIC_SIGNUP ?? "true") !== "false";
  if (!publicAllowed && !body.inviteToken) {
    return c.json({ error: "Public signup is disabled on this self-hosted instance. Use an invite link." }, 403);
  }

  const turnstileOk = await verifyTurnstile(c.env, body.turnstileToken, c.req.header("cf-connecting-ip"));
  if (!turnstileOk) {
    return c.json({ error: "Human verification failed. Please retry Turnstile." }, 400);
  }

  const existing = await c.env.DB.prepare(`SELECT id FROM users WHERE email = ?`)
    .bind(email)
    .first<{ id: string }>();
  if (existing) {
    return c.json({ error: "An account with this email already exists." }, 409);
  }

  const userId = createId("usr");
  const passwordHash = await hashPassword(body.password);
  await c.env.DB.prepare(`INSERT INTO users (id, email, password_hash, display_name) VALUES (?, ?, ?, ?)`)
    .bind(userId, email, passwordHash, body.displayName.trim())
    .run();

  let defaultWorkspaceId: string | null = null;

  // If signing up via a Team Invite, attach the user to the invited workspace(s).
  if (body.inviteToken) {
    defaultWorkspaceId = await acceptInviteForUser(c.env.DB, body.inviteToken, userId, email);
  }

  // Otherwise bootstrap an Organization and first Labeled Workspace.
  if (!defaultWorkspaceId) {
    const orgId = createId("org");
    await c.env.DB.prepare(`INSERT INTO organizations (id, name, owner_user_id) VALUES (?, ?, ?)`)
      .bind(orgId, (body.orgName || `${body.displayName}'s Studio`).trim(), userId)
      .run();

    const ws = await createWorkspaceRecord({
      db: c.env.DB,
      vault: getVault(c.env),
      orgId,
      ownerUserId: userId,
      name: (body.firstWorkspaceName || "Primary Workspace").trim(),
      labels: body.firstWorkspaceLabel
        ? [{ name: body.firstWorkspaceLabel.trim(), tone: "teal" }]
        : [{ name: "Agency", tone: "teal" }],
      currency: body.currency.toUpperCase(),
      timezone: body.timezone,
    });
    defaultWorkspaceId = ws.id;
  }

  const rawSession = randomToken(32);
  const tokenHash = await sha256Hex(rawSession);
  const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
  await c.env.DB.prepare(`INSERT INTO sessions (id, token_hash, user_id, expires_at) VALUES (?, ?, ?, ?)`)
    .bind(createId("ses"), tokenHash, userId, expiresAt)
    .run();

  c.header("Set-Cookie", buildSessionCookie(rawSession, c.req.url.startsWith("https://")));
  return c.json(
    {
      user: { id: userId, email, displayName: body.displayName.trim() },
      defaultWorkspaceId,
    },
    201,
  );
});

app.post("/api/auth/login", async (c) => {
  const body = z
    .object({
      email: z.string().email(),
      password: z.string().min(1),
    })
    .parse(await c.req.json());

  const email = body.email.trim().toLowerCase();
  const user = await c.env.DB.prepare(`SELECT id, email, password_hash, display_name FROM users WHERE email = ?`)
    .bind(email)
    .first<{ id: string; email: string; password_hash: string; display_name: string }>();

  if (!user || !(await verifyPassword(body.password, user.password_hash))) {
    return c.json({ error: "Invalid email or password" }, 401);
  }

  const rawSession = randomToken(32);
  const tokenHash = await sha256Hex(rawSession);
  const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
  await c.env.DB.prepare(`INSERT INTO sessions (id, token_hash, user_id, expires_at) VALUES (?, ?, ?, ?)`)
    .bind(createId("ses"), tokenHash, user.id, expiresAt)
    .run();

  c.header("Set-Cookie", buildSessionCookie(rawSession, c.req.url.startsWith("https://")));
  return c.json({
    user: { id: user.id, email: user.email, displayName: user.display_name },
  });
});

app.post("/api/auth/logout", async (c) => {
  const cookie = c.req.header("cookie");
  const match = cookie?.match(/adstalk_session=([^;]+)/);
  if (match?.[1]) {
    const tokenHash = await sha256Hex(decodeURIComponent(match[1]));
    await c.env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(tokenHash).run();
  }
  c.header("Set-Cookie", clearSessionCookie(c.req.url.startsWith("https://")));
  return c.json({ ok: true });
});

app.get("/api/auth/me", async (c) => {
  const user = await getSessionUser(c);
  if (!user) return c.json({ user: null, workspaces: [] });

  const workspaces = await listUserWorkspaces(c.env.DB, user.id);
  return c.json({ user, workspaces });
});

// ---------------------------------------------------------------------------
// 4. Labeled Workspaces CRUD
// ---------------------------------------------------------------------------
app.get("/api/workspaces", async (c) => {
  const user = await requireUser(c);
  const workspaces = await listUserWorkspaces(c.env.DB, user.id);
  return c.json({ workspaces });
});

const WorkspaceLabelSchema = z.object({
  name: z.string().min(1).max(32),
  tone: z.enum(["teal", "orange", "stone", "ochre", "plum"]).default("teal"),
});

app.post("/api/workspaces", async (c) => {
  const user = await requireUser(c);
  const body = z
    .object({
      name: z.string().min(2).max(80),
      labels: z.array(WorkspaceLabelSchema).max(6).default([{ name: "Client", tone: "teal" }]),
      currency: z.string().length(3).default("USD"),
      timezone: z.string().min(2).max(60).default("UTC"),
      monthlyBudgetTarget: z.number().positive().optional(),
      targetCpa: z.number().positive().optional(),
      targetRoas: z.number().positive().optional(),
    })
    .parse(await c.req.json());

  // Use user's owned org or create one automatically.
  let org = await c.env.DB.prepare(`SELECT id FROM organizations WHERE owner_user_id = ? LIMIT 1`)
    .bind(user.id)
    .first<{ id: string }>();
  if (!org) {
    const orgId = createId("org");
    await c.env.DB.prepare(`INSERT INTO organizations (id, name, owner_user_id) VALUES (?, ?, ?)`)
      .bind(orgId, `${user.displayName}'s Studio`, user.id)
      .run();
    org = { id: orgId };
  }

  const ws = await createWorkspaceRecord({
    db: c.env.DB,
    vault: getVault(c.env),
    orgId: org.id,
    ownerUserId: user.id,
    name: body.name.trim(),
    labels: body.labels,
    currency: body.currency.toUpperCase(),
    timezone: body.timezone,
    monthlyBudgetTarget: body.monthlyBudgetTarget,
    targetCpa: body.targetCpa,
    targetRoas: body.targetRoas,
  });

  return c.json({ workspace: ws }, 201);
});

app.patch("/api/w/:wsId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const body = z
    .object({
      name: z.string().min(2).max(80).optional(),
      labels: z.array(WorkspaceLabelSchema).max(6).optional(),
      currency: z.string().length(3).optional(),
      timezone: z.string().min(2).max(60).optional(),
      monthlyBudgetTarget: z.number().positive().nullable().optional(),
      targetCpa: z.number().positive().nullable().optional(),
      targetRoas: z.number().positive().nullable().optional(),
      targetMer: z.number().positive().nullable().optional(),
      allowedIngestSenders: z.array(z.string().min(3)).max(20).optional(),
    })
    .parse(await c.req.json());

  const sets: string[] = [];
  const params: unknown[] = [];
  if (body.name !== undefined) {
    sets.push("name = ?");
    params.push(body.name.trim());
  }
  if (body.labels !== undefined) {
    sets.push("labels_json = ?");
    params.push(JSON.stringify(body.labels));
  }
  if (body.currency !== undefined) {
    sets.push("currency = ?");
    params.push(body.currency.toUpperCase());
  }
  if (body.timezone !== undefined) {
    sets.push("timezone = ?");
    params.push(body.timezone);
  }
  if (body.monthlyBudgetTarget !== undefined) {
    sets.push("monthly_budget_target = ?");
    params.push(body.monthlyBudgetTarget);
  }
  if (body.targetCpa !== undefined) {
    sets.push("target_cpa = ?");
    params.push(body.targetCpa);
  }
  if (body.targetRoas !== undefined) {
    sets.push("target_roas = ?");
    params.push(body.targetRoas);
  }
  if (body.targetMer !== undefined) {
    sets.push("target_mer = ?");
    params.push(body.targetMer);
  }
  if (body.allowedIngestSenders !== undefined) {
    sets.push("allowed_ingest_senders_json = ?");
    params.push(JSON.stringify(body.allowedIngestSenders));
  }

  if (sets.length > 0) {
    await c.env.DB.prepare(`UPDATE workspaces SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...params, wdb.workspaceId)
      .run();
    await wdb.logAudit({
      action: "workspace.updated",
      resourceType: "workspace",
      resourceId: wdb.workspaceId,
      summary: "Updated workspace settings and labels",
      payload: body,
    });
  }

  return c.json({ ok: true });
});

app.post("/api/w/:wsId/rotate-ingest-token", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const nextToken = randomToken(18);
  await c.env.DB.prepare(`UPDATE workspaces SET ingest_email_token = ? WHERE id = ?`)
    .bind(nextToken, wdb.workspaceId)
    .run();
  await wdb.logAudit({
    action: "workspace.ingest_token_rotated",
    resourceType: "workspace",
    resourceId: wdb.workspaceId,
    summary: "Rotated inbound CSV report email token",
  });
  const domain = c.env.INGEST_EMAIL_DOMAIN || "ingest.gabe.social";
  return c.json({ ingestEmail: `ingest+${nextToken}@${domain}` });
});

// ---------------------------------------------------------------------------
// 5. Team Member Invites & Per-Workspace RBAC Management
// ---------------------------------------------------------------------------
app.get("/api/w/:wsId/members", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const ws = await wdb.getWorkspace();

  const members = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.display_name, wm.role, wm.created_at
     FROM workspace_members wm
     JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id = ?
     ORDER BY wm.created_at ASC`,
  )
    .bind(wdb.workspaceId)
    .all<{ id: string; email: string; display_name: string; role: WorkspaceRole; created_at: string }>();

  const invites = await c.env.DB.prepare(
    `SELECT id, email, role, scope_type, scope_values_json, expires_at, created_at
     FROM team_invites
     WHERE org_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
     ORDER BY created_at DESC`,
  )
    .bind(ws.org_id, new Date().toISOString())
    .all<{
      id: string;
      email: string;
      role: WorkspaceRole;
      scope_type: string;
      scope_values_json: string;
      expires_at: string;
      created_at: string;
    }>();

  return c.json({
    members: members.results ?? [],
    pendingInvites: (invites.results ?? []).map((inv) => ({
      ...inv,
      scopeValues: JSON.parse(inv.scope_values_json || "[]"),
    })),
  });
});

app.post("/api/w/:wsId/invites", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const ws = await wdb.getWorkspace();

  const body = z
    .object({
      email: z.string().email(),
      role: z.enum(["admin", "editor", "viewer"]).default("editor"),
      scopeType: z.enum(["workspaces", "label", "all"]).default("workspaces"),
      scopeValues: z.array(z.string()).default([]),
    })
    .parse(await c.req.json());

  const scopeValues =
    body.scopeType === "workspaces" && body.scopeValues.length === 0
      ? [wdb.workspaceId]
      : body.scopeValues;

  const rawInviteToken = randomToken(28);
  const tokenHash = await sha256Hex(rawInviteToken);
  const inviteId = createId("inv");
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO team_invites (
      id, org_id, email, role, scope_type, scope_values_json, token_hash, invited_by, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      inviteId,
      ws.org_id,
      body.email.trim().toLowerCase(),
      body.role,
      body.scopeType,
      JSON.stringify(scopeValues),
      tokenHash,
      user.id,
      expiresAt,
    )
    .run();

  await wdb.logAudit({
    action: "team.invite_created",
    resourceType: "team_invite",
    resourceId: inviteId,
    summary: `Invited ${body.email.trim().toLowerCase()} as ${body.role} (${body.scopeType})`,
    payload: { email: body.email.trim().toLowerCase(), role: body.role, scopeType: body.scopeType },
  });

  const inviteUrl = `${getBaseUrl(c)}/invite/${rawInviteToken}`;
  return c.json({ inviteId, inviteUrl, expiresAt }, 201);
});

app.get("/api/invites/:token", async (c) => {
  const tokenHash = await sha256Hex(c.req.param("token"));
  const inv = await c.env.DB.prepare(
    `SELECT ti.id, ti.email, ti.role, ti.scope_type, ti.expires_at, o.name AS org_name
     FROM team_invites ti
     JOIN organizations o ON o.id = ti.org_id
     WHERE ti.token_hash = ? AND ti.accepted_at IS NULL AND ti.revoked_at IS NULL AND ti.expires_at > ?`,
  )
    .bind(tokenHash, new Date().toISOString())
    .first<{
      id: string;
      email: string;
      role: string;
      scope_type: string;
      expires_at: string;
      org_name: string;
    }>();

  if (!inv) return c.json({ error: "Invite link is invalid or expired" }, 404);
  return c.json({ invite: inv });
});

app.post("/api/invites/:token/accept", async (c) => {
  const user = await requireUser(c);
  const workspaceId = await acceptInviteForUser(c.env.DB, c.req.param("token"), user.id, user.email);
  return c.json({ ok: true, workspaceId });
});

app.delete("/api/w/:wsId/invites/:inviteId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const ws = await wdb.getWorkspace();
  await c.env.DB.prepare(`UPDATE team_invites SET revoked_at = ? WHERE id = ? AND org_id = ?`)
    .bind(new Date().toISOString(), c.req.param("inviteId"), ws.org_id)
    .run();
  return c.json({ ok: true });
});

app.delete("/api/w/:wsId/members/:targetUserId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const targetUserId = c.req.param("targetUserId");

  const target = await c.env.DB.prepare(
    `SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?`,
  )
    .bind(wdb.workspaceId, targetUserId)
    .first<{ role: WorkspaceRole }>();

  if (!target) throw new NotFoundError("Member not found");
  if (target.role === "owner") {
    throw new AccessDeniedError("Cannot remove workspace owner");
  }

  await c.env.DB.prepare(`DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?`)
    .bind(wdb.workspaceId, targetUserId)
    .run();

  // Strip revoked workspace from any active MCP OAuth tokens held by that user.
  const userMcpTokens = await c.env.DB.prepare(
    `SELECT id, allowed_workspace_ids_json FROM mcp_oauth_tokens WHERE user_id = ? AND revoked_at IS NULL`,
  )
    .bind(targetUserId)
    .all<{ id: string; allowed_workspace_ids_json: string }>();

  for (const tok of userMcpTokens.results ?? []) {
    const ids = (JSON.parse(tok.allowed_workspace_ids_json || "[]") as string[]).filter(
      (id) => id !== wdb.workspaceId,
    );
    await c.env.DB.prepare(`UPDATE mcp_oauth_tokens SET allowed_workspace_ids_json = ? WHERE id = ?`)
      .bind(JSON.stringify(ids), tok.id)
      .run();
  }

  // Notify the per-workspace Durable Object to terminate active agent WebSockets immediately.
  if (c.env.WORKSPACE_AGENT) {
    const stub = c.env.WORKSPACE_AGENT.get(c.env.WORKSPACE_AGENT.idFromName(wdb.workspaceId));
    await stub.fetch("https://do/revoke-user", {
      method: "POST",
      body: JSON.stringify({ userId: targetUserId }),
    });
  }

  await wdb.logAudit({
    action: "team.member_revoked",
    resourceType: "workspace_member",
    resourceId: targetUserId,
    summary: `Revoked workspace access, MCP scopes, and agent sessions for user ${targetUserId}`,
  });

  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 6. Connections, 1-Click Platform OAuth, Token Vault, Sync & CSV Ingestion
// ---------------------------------------------------------------------------
app.get("/api/oauth/:provider/callback", handlePlatformOAuthCallback);

app.get("/api/w/:wsId/oauth/providers", async (c) => {
  await openWorkspaceForUser(c, c.req.param("wsId"));
  return c.json({ providers: getOAuthProvidersStatus(c.env, getBaseUrl(c)) });
});

app.post("/api/w/:wsId/oauth/:provider/start", handlePlatformOAuthStart);
app.get("/api/w/:wsId/oauth/pending/:pendingId", handleGetPendingOAuthSelection);
app.post("/api/w/:wsId/oauth/pending/:pendingId/confirm", handleConfirmPendingOAuthSelection);

app.get("/api/w/:wsId/connections", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const rows = await wdb.all<{
    id: string;
    channel: string;
    auth_mode: string;
    status: string;
    account_id: string;
    account_name: string;
    last_synced_at: string | null;
    last_error: string | null;
    created_at: string;
  }>(
    `SELECT id, channel, auth_mode, status, account_id, account_name, last_synced_at, last_error, created_at
     FROM connections WHERE workspace_id = ? ORDER BY created_at DESC`,
  );
  return c.json({ connections: rows, catalog: CONNECTOR_CATALOG });
});

app.post("/api/w/:wsId/connections", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");

  const body = z
    .object({
      channel: z.string().min(2),
      authMode: z.enum(["oauth", "system_user", "mcp_pkce", "byo_token", "csv_email", "windsor"]),
      accountId: z.string().min(1).max(120),
      accountName: z.string().min(1).max(120),
      readToken: z.string().optional(),
      writeToken: z.string().optional(),
    })
    .parse(await c.req.json());

  if (!getConnectorMeta(body.channel)) {
    return c.json({ error: `Unsupported channel: ${body.channel}` }, 400);
  }

  const ws = await wdb.getWorkspace();
  const vault = getVault(c.env);

  const encryptedRead = body.readToken
    ? await vault.encryptForWorkspace(
        ws.id,
        ws.wrapped_dek,
        ws.kek_version,
        JSON.stringify({ accessToken: body.readToken }),
        `conn:${body.channel}:read`,
      )
    : null;

  const encryptedWrite = body.writeToken
    ? await vault.encryptForWorkspace(
        ws.id,
        ws.wrapped_dek,
        ws.kek_version,
        JSON.stringify({ accessToken: body.writeToken }),
        `conn:${body.channel}:write`,
      )
    : null;

  const id = createId("con");
  await wdb.upsert("connections", {
    id,
    channel: body.channel,
    auth_mode: body.authMode,
    status: "connected",
    account_id: body.accountId.trim(),
    account_name: body.accountName.trim(),
    encrypted_read_credentials: encryptedRead,
    encrypted_write_credentials: encryptedWrite,
    metadata_json: JSON.stringify({ hasWriteToken: Boolean(encryptedWrite) }),
  });

  await wdb.logAudit({
    action: "connection.added",
    resourceType: "connection",
    resourceId: id,
    summary: `Connected ${body.channel} (${body.accountName}) via ${body.authMode}`,
    payload: { channel: body.channel, accountId: body.accountId, authMode: body.authMode },
  });

  return c.json({ id, status: "connected" }, 201);
});

app.delete("/api/w/:wsId/connections/:connId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  await wdb.deleteById("connections", c.req.param("connId"));
  await wdb.logAudit({
    action: "connection.removed",
    resourceType: "connection",
    resourceId: c.req.param("connId"),
    summary: "Removed channel connection and encrypted credentials",
  });
  return c.json({ ok: true });
});

app.post("/api/w/:wsId/connections/:connId/sync", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const body = (await c.req.json().catch(() => ({}))) as { startDate?: string; endDate?: string; days?: number };
  const endDate = body.endDate || new Date().toISOString().slice(0, 10);
  const days = Math.min(365, Math.max(7, Number(body.days || 365)));
  const startDate =
    body.startDate || new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const result = await syncConnection({
    wdb,
    storage: c.env.STORAGE,
    vault: getVault(c.env),
    connectionId: c.req.param("connId"),
    startDate,
    endDate,
    oauthRefresh: {
      googleClientId: c.env.GOOGLE_CLIENT_ID,
      googleClientSecret: c.env.GOOGLE_CLIENT_SECRET,
    },
  });
  return c.json({ result });
});

app.post("/api/w/:wsId/sync-all", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const body = (await c.req.json().catch(() => ({}))) as {
    startDate?: string;
    endDate?: string;
    days?: number;
    connectionIds?: string[];
  };
  const endDate = body.endDate || new Date().toISOString().slice(0, 10);
  const days = Math.min(365, Math.max(7, Number(body.days || 365)));
  const startDate =
    body.startDate || new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const results = await syncWorkspaceConnections({
    wdb,
    storage: c.env.STORAGE,
    vault: getVault(c.env),
    startDate,
    endDate,
    connectionIds: body.connectionIds,
    oauthRefresh: {
      googleClientId: c.env.GOOGLE_CLIENT_ID,
      googleClientSecret: c.env.GOOGLE_CLIENT_SECRET,
    },
  });
  const totalRows = results.reduce((sum, r) => sum + r.rowsUpserted, 0);
  return c.json({ ok: true, startDate, endDate, totalRows, results });
});

app.post("/api/w/:wsId/ingest/csv", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const form = await c.req.formData();
  const file = form.get("file");
  const channel = String(form.get("channel") || "csv_email") as ChannelId;
  const sourceType = String(form.get("sourceType") || "revenue") as "paid" | "organic" | "web" | "revenue";

  if (!(file instanceof File)) {
    return c.json({ error: "CSV file field is required" }, 400);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await ingestCsvPayload({
    wdb,
    storage: c.env.STORAGE,
    filename: file.name,
    bytes,
    channel,
    sourceType,
  });
  return c.json({ result }, 201);
});

// Direct image/video creative asset upload into private workspace R2 storage.
app.post("/api/w/:wsId/creatives/upload", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");

  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return c.json({ error: "Creative image or video file is required" }, 400);
  }
  if (file.size > 25 * 1024 * 1024) {
    return c.json({ error: "Creative asset exceeds 25 MB limit" }, 400);
  }

  const contentType = file.type || "application/octet-stream";
  const isVideo = contentType.startsWith("video/") || /\.(mp4|webm|mov)$/i.test(file.name);
  const isImage = contentType.startsWith("image/") || /\.(jpg|jpeg|png|webp|gif)$/i.test(file.name);
  if (!isVideo && !isImage) {
    return c.json({ error: "Only JPG, PNG, WebP, GIF, MP4, WebM, and MOV files are supported" }, 400);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const phash = Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const ext = (file.name.split(".").pop() || (isVideo ? "mp4" : "jpg"))
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const creativeId = createId("crt");
  const r2Key = wdb.buildR2Key("creatives", `${creativeId}_${phash}.${ext}`);

  await c.env.STORAGE.put(r2Key, bytes, {
    httpMetadata: { contentType: isVideo ? contentType || "video/mp4" : contentType || "image/jpeg" },
    customMetadata: { workspaceId: wdb.workspaceId, phash, mediaType: isVideo ? "video" : "image" },
  });

  const title = String(form.get("title") || file.name.replace(/\.[^.]+$/, "")).trim().slice(0, 120);
  const caption = String(form.get("caption") || "").trim() || null;
  const channel = String(form.get("channel") || "meta_ads");
  const sourceType = form.get("sourceType") === "organic" ? "organic" : "paid";
  const aspectRatio = String(form.get("aspectRatio") || (isVideo ? "9:16" : "16:9"));

  await wdb.insert("creative_assets", {
    id: creativeId,
    channel,
    source_type: sourceType,
    external_id: `upload_${creativeId}`,
    phash,
    media_type: isVideo ? "video" : "image",
    title,
    caption,
    r2_thumb_key: isImage ? r2Key : null,
    r2_media_key: r2Key,
    aspect_ratio: aspectRatio,
  });

  await wdb.logAudit({
    action: "creative.uploaded",
    resourceType: "creative_asset",
    resourceId: creativeId,
    summary: `Uploaded ${isVideo ? "video" : "image"} creative "${title}" (${Math.round(file.size / 1024)} KB) to private R2`,
    payload: { r2Key, phash, channel, sourceType },
  });

  return c.json(
    {
      creativeId,
      mediaType: isVideo ? "video" : "image",
      r2MediaKey: r2Key,
      r2ThumbKey: isImage ? r2Key : null,
      phash,
    },
    201,
  );
});

// Private R2 media proxy strictly verifying workspace ownership + supporting HTTP Range video streaming.
app.get("/api/w/:wsId/media/:key{.*}", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const key = decodeURIComponent(c.req.param("key"));
  wdb.assertOwnsR2Key(key);

  const rangeHeader = c.req.header("range");
  if (rangeHeader) {
    const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
    if (match) {
      const start = Number(match[1]);
      const head = await c.env.STORAGE.head(key);
      if (!head) throw new NotFoundError("Media object not found");
      const end = match[2] ? Math.min(Number(match[2]), head.size - 1) : head.size - 1;
      const length = end - start + 1;
      const obj = await c.env.STORAGE.get(key, { range: { offset: start, length } });
      if (!obj) throw new NotFoundError("Media object not found");
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      headers.set("Accept-Ranges", "bytes");
      headers.set("Content-Range", `bytes ${start}-${end}/${head.size}`);
      headers.set("Content-Length", String(length));
      headers.set("Cache-Control", "private, max-age=3600");
      return new Response(obj.body, { status: 206, headers });
    }
  }

  const obj = await c.env.STORAGE.get(key);
  if (!obj) throw new NotFoundError("Media object not found");
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Length", String(obj.size));
  headers.set("Cache-Control", "private, max-age=3600");
  return new Response(obj.body, { headers });
});

// ---------------------------------------------------------------------------
// 7. Semantic Analytics, Creatives, Vision Tagging, Audiences & Daily Habits
// ---------------------------------------------------------------------------
function resolveDateWindow(c: { req: { query: (k: string) => string | undefined } }) {
  const endDate = c.req.query("endDate") || new Date().toISOString().slice(0, 10);
  const rawDays = c.req.query("days") || "30";
  if (rawDays === "ytd") {
    const startDate = `${endDate.slice(0, 4)}-01-01`;
    const diffDays = Math.max(
      1,
      Math.round((new Date(`${endDate}T00:00:00Z`).getTime() - new Date(`${startDate}T00:00:00Z`).getTime()) / 86_400_000) + 1,
    );
    return { startDate, endDate, days: diffDays };
  }
  const days = Math.min(365, Math.max(1, Number(rawDays) || 30));
  const startDate =
    c.req.query("startDate") ||
    new Date(new Date(`${endDate}T00:00:00Z`).getTime() - (days - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);
  return { startDate, endDate, days };
}

app.get("/api/w/:wsId/overview", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const { startDate, endDate } = resolveDateWindow(c);
  const rawAccountIds = c.req.query("accountIds") || c.req.query("accountId") || "";
  const accountIds = rawAccountIds
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const accountFilter = accountIds.length > 0 ? { accountIds } : {};

  const [connections, byAccount, byDate, byChannel, byCampaign, topCreatives, fatigued] = await Promise.all([
    wdb.all<{
      id: string;
      channel: string;
      account_id: string;
      account_name: string;
      status: string;
      last_synced_at: string | null;
      last_error: string | null;
    }>(
      `SELECT id, channel, account_id, account_name, status, last_synced_at, last_error
       FROM connections WHERE workspace_id = ? ORDER BY created_at ASC`,
    ),
    querySemanticMetrics(wdb, { startDate, endDate, groupBy: "account", limit: 50 }),
    querySemanticMetrics(wdb, { startDate, endDate, groupBy: "date", limit: 366, ...accountFilter }),
    querySemanticMetrics(wdb, { startDate, endDate, groupBy: "channel", limit: 20, ...accountFilter }),
    querySemanticMetrics(wdb, { startDate, endDate, groupBy: "campaign", limit: 50, ...accountFilter }),
    getTopCreatives(wdb, { startDate, endDate, sourceType: "all", sortBy: "spend", limit: 12 }),
    detectThreeDayFatigue(wdb, endDate),
  ]);

  const metricsByAccount = new Map(byAccount.rows.map((r) => [r.key, r]));
  const accounts = connections.map((conn) => {
    const agg = metricsByAccount.get(conn.account_id);
    return {
      connectionId: conn.id,
      channel: conn.channel,
      accountId: conn.account_id,
      accountName: conn.account_name,
      status: conn.status,
      lastSyncedAt: conn.last_synced_at,
      lastError: conn.last_error,
      currency: agg?.currency || byDate.currency,
      metrics: agg?.metrics || {
        spend: 0,
        impressions: 0,
        reach: 0,
        clicks: 0,
        conversions: 0,
        revenue: 0,
        sessions: 0,
        roas: 0,
        cpa: 0,
        ctr: 0,
      },
    };
  });

  const pendingApprovals = await wdb.first<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM campaign_plans WHERE workspace_id = ? AND status = 'pending_approval'`,
  );

  return c.json({
    dateRange: { startDate, endDate },
    currency: byDate.currency,
    attributionWindow: byDate.attributionWindow,
    selectedAccountIds: accountIds,
    accounts,
    totals: byDate.totals,
    trend: byDate.rows,
    byChannel: byChannel.rows,
    byCampaign: byCampaign.rows,
    boostCandidates: topCreatives.filter((item) => item.boostCandidate).slice(0, 5),
    fatigueWatch: fatigued,
    pendingApprovalCount: Number(pendingApprovals?.cnt || 0),
  });
});

app.post("/api/w/:wsId/query", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const body = await c.req.json();
  const data = await querySemanticMetrics(wdb, body);
  return c.json(data);
});

app.get("/api/w/:wsId/creatives", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const { startDate, endDate } = resolveDateWindow(c);
  const creatives = await getTopCreatives(wdb, {
    startDate,
    endDate,
    sourceType: (c.req.query("sourceType") as "all" | "paid" | "organic") || "all",
    channel: c.req.query("channel") || undefined,
    tagFilter: c.req.query("tag") || undefined,
    sortBy:
      (c.req.query("sortBy") as "spend" | "roas" | "cpa" | "hookRate" | "ctr" | "organicEngagementRate") ||
      "spend",
  });
  return c.json({ creatives, dateRange: { startDate, endDate } });
});

app.post("/api/w/:wsId/creatives/:creativeId/tag", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const creativeId = c.req.param("creativeId");
  const asset = await wdb.first<{
    id: string;
    title: string;
    caption: string | null;
    media_type: string;
    duration_sec: number | null;
  }>(`SELECT id, title, caption, media_type, duration_sec FROM creative_assets WHERE workspace_id = ? AND id = ?`, creativeId);

  if (!asset) throw new NotFoundError("Creative not found");

  // Load workspace BYOK Gemini key if configured; else fall back to env or deterministic tagger.
  let geminiKey = c.env.DEFAULT_GEMINI_API_KEY;
  const byok = await wdb.first<{ encrypted_api_key: string }>(
    `SELECT encrypted_api_key FROM byok_keys WHERE workspace_id = ? AND provider = 'gemini'`,
  );
  if (byok) {
    const ws = await wdb.getWorkspace();
    geminiKey = await getVault(c.env).decryptForWorkspace(
      ws.id,
      ws.wrapped_dek,
      ws.kek_version,
      byok.encrypted_api_key,
      "byok:gemini",
    );
  }

  const tags = await tagCreativeAsset({
    title: asset.title,
    caption: asset.caption,
    mediaType: asset.media_type,
    durationSec: asset.duration_sec,
    geminiApiKey: geminiKey,
    aiGatewayUrl: c.env.CLOUDFLARE_AI_GATEWAY_URL,
  });

  await wdb.updateById("creative_assets", creativeId, { ai_tags_json: JSON.stringify(tags) });
  return c.json({ creativeId, tags });
});

app.get("/api/w/:wsId/audiences", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const { startDate, endDate } = resolveDateWindow(c);
  const dimensionType =
    (c.req.query("dimension") as "placement" | "geo" | "age_gender" | "targeting" | "landing_page") ||
    "placement";
  const rows = await getAudienceBreakdowns(wdb, {
    startDate,
    endDate,
    dimensionType,
    channel: c.req.query("channel") || undefined,
  });
  return c.json({ dimensionType, dateRange: { startDate, endDate }, rows });
});

app.get("/api/w/:wsId/explain-change", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const { startDate, endDate, days } = resolveDateWindow(c);
  const prevEnd = new Date(new Date(`${startDate}T00:00:00Z`).getTime() - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const prevStart = new Date(new Date(`${prevEnd}T00:00:00Z`).getTime() - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const report = await explainMetricChange(wdb, {
    currentStart: startDate,
    currentEnd: endDate,
    previousStart: prevStart,
    previousEnd: prevEnd,
    channel: c.req.query("channel") || undefined,
  });
  return c.json(report);
});

// ---------------------------------------------------------------------------
// 8. Dynamic Dashboards & Strictly Pinned Client Share Links
// ---------------------------------------------------------------------------
app.get("/api/w/:wsId/dashboards", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const rows = await wdb.all<{
    id: string;
    title: string;
    description: string | null;
    prompt_source: string | null;
    spec_json: string;
    pinned: number;
    share_token_hash: string | null;
    share_expires_at: string | null;
    created_at: string;
  }>(`SELECT * FROM dashboards WHERE workspace_id = ? ORDER BY pinned DESC, created_at DESC`);
  return c.json({
    dashboards: rows.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      promptSource: r.prompt_source,
      spec: JSON.parse(r.spec_json),
      pinned: r.pinned === 1,
      isShared: Boolean(r.share_token_hash),
      shareExpiresAt: r.share_expires_at,
      createdAt: r.created_at,
    })),
  });
});

app.post("/api/w/:wsId/dashboards/generate", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const body = z
    .object({
      prompt: z.string().min(3).max(500),
      title: z.string().min(2).max(120).optional(),
      pinned: z.boolean().optional(),
    })
    .parse(await c.req.json());

  const spec = DashboardSpecSchema.parse(composeDashboardFromPrompt(body.prompt));
  if (body.title) spec.title = body.title;

  // Auto-bind portfolio/account names mentioned in the prompt (e.g. "SCM", "HardMute")
  const conns = await wdb.all<{ account_id: string; account_name: string }>(
    `SELECT account_id, account_name FROM connections WHERE workspace_id = ?`,
  );
  const lowerPrompt = body.prompt.toLowerCase();
  const matchedIds = conns
    .filter((conn) => {
      const name = conn.account_name.trim().toLowerCase();
      return name.length >= 2 && lowerPrompt.includes(name);
    })
    .map((conn) => conn.account_id);
  if (matchedIds.length > 0) {
    spec.accountIds = matchedIds;
  }

  const id = createId("dsh");
  await wdb.insert("dashboards", {
    id,
    title: spec.title,
    description: spec.description ?? null,
    prompt_source: body.prompt,
    spec_json: JSON.stringify(spec),
    pinned: body.pinned ? 1 : 0,
    created_by: user.id,
  });

  await wdb.logAudit({
    action: "dashboard.generated",
    resourceType: "dashboard",
    resourceId: id,
    summary: `Built dynamic dashboard "${spec.title}"`,
  });

  return c.json({ id, spec }, 201);
});

app.post("/api/w/:wsId/dashboards/:dashId/share", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const body = z
    .object({
      expiresInDays: z.number().int().min(1).max(365).default(30),
      passcode: z.string().min(4).max(40).optional(),
    })
    .parse(await c.req.json().catch(() => ({})));

  const dashId = c.req.param("dashId");
  const rawToken = randomToken(28);
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + body.expiresInDays * 86_400_000).toISOString();
  const passcodeHash = body.passcode ? await hashPassword(body.passcode) : null;

  await wdb.updateById("dashboards", dashId, {
    share_token_hash: tokenHash,
    share_expires_at: expiresAt,
    share_passcode_hash: passcodeHash,
  });

  await wdb.logAudit({
    action: "dashboard.shared",
    resourceType: "dashboard",
    resourceId: dashId,
    summary: `Issued pinned read-only share link expiring ${expiresAt.slice(0, 10)}`,
  });

  return c.json({ shareUrl: `${getBaseUrl(c)}/share/${rawToken}`, expiresAt });
});

app.delete("/api/w/:wsId/dashboards/:dashId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  await wdb.deleteById("dashboards", c.req.param("dashId"));
  return c.json({ ok: true });
});

// Public read-only endpoint strictly pinned to ONE dashboard + ONE workspace.
app.get("/api/share/:shareToken", async (c) => {
  const tokenHash = await sha256Hex(c.req.param("shareToken"));
  const dash = await c.env.DB.prepare(
    `SELECT d.*, w.name AS workspace_name, w.currency
     FROM dashboards d
     JOIN workspaces w ON w.id = d.workspace_id
     WHERE d.share_token_hash = ? AND (d.share_expires_at IS NULL OR d.share_expires_at > ?)`,
  )
    .bind(tokenHash, new Date().toISOString())
    .first<{
      id: string;
      workspace_id: string;
      workspace_name: string;
      currency: string;
      title: string;
      description: string | null;
      spec_json: string;
      share_passcode_hash: string | null;
    }>();

  if (!dash) return c.json({ error: "Shared dashboard not found or expired" }, 404);

  if (dash.share_passcode_hash) {
    const provided = c.req.header("x-share-passcode") || "";
    if (!provided || !(await verifyPassword(provided, dash.share_passcode_hash))) {
      return c.json({ error: "Passcode required", passcodeRequired: true }, 401);
    }
  }

  const wdb = WorkspaceDB.openSystem(c.env.DB, dash.workspace_id, "share_link");
  const spec = DashboardSpecSchema.parse(JSON.parse(dash.spec_json));
  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - (spec.defaultDateRangeDays - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const [trend, byChannel, creatives] = await Promise.all([
    querySemanticMetrics(wdb, { startDate, endDate, groupBy: "date", limit: 90 }),
    querySemanticMetrics(wdb, { startDate, endDate, groupBy: "channel", limit: 20 }),
    getTopCreatives(wdb, { startDate, endDate, sourceType: "all", sortBy: "roas", limit: 8 }),
  ]);

  return c.json({
    dashboard: {
      id: dash.id,
      title: dash.title,
      description: dash.description,
      workspaceName: dash.workspace_name,
      currency: dash.currency,
      spec,
    },
    data: {
      dateRange: { startDate, endDate },
      totals: trend.totals,
      trend: trend.rows,
      byChannel: byChannel.rows,
      creatives,
    },
  });
});

// ---------------------------------------------------------------------------
// 9. Guardrails, Campaign Plans, 2-Step Approval Queue, Kill Switch & Audit Log
// ---------------------------------------------------------------------------
app.get("/api/w/:wsId/guardrails", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const policy = await wdb.getGuardrailPolicy();
  return c.json({ policy });
});

app.patch("/api/w/:wsId/guardrails", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const current = await wdb.getGuardrailPolicy();
  const body = z
    .object({
      maxDailyBudget: z.number().positive().optional(),
      maxBudgetChangePct: z.number().min(1).max(200).optional(),
      allowedAccountIds: z.array(z.string()).optional(),
      namingPattern: z.string().min(3).max(160).optional(),
      mandatoryUtmTemplate: z.string().min(3).max(300).optional(),
    })
    .parse(await c.req.json());

  await wdb.upsert("guardrail_policies", {
    max_daily_budget: body.maxDailyBudget ?? current.max_daily_budget,
    max_budget_change_pct: body.maxBudgetChangePct ?? current.max_budget_change_pct,
    allowed_account_ids_json: JSON.stringify(body.allowedAccountIds ?? current.allowed_account_ids),
    naming_pattern: body.namingPattern ?? current.naming_pattern,
    mandatory_utm_template: body.mandatoryUtmTemplate ?? current.mandatory_utm_template,
    kill_switch_active: current.kill_switch_active ? 1 : 0,
    updated_at: new Date().toISOString(),
  });

  await wdb.logAudit({
    action: "guardrails.updated",
    resourceType: "guardrail_policy",
    resourceId: wdb.workspaceId,
    summary: "Updated workspace spend ceilings and naming/UTM guardrails",
    payload: body,
    previousState: current,
  });

  return c.json({ policy: await wdb.getGuardrailPolicy() });
});

app.post("/api/w/:wsId/kill-switch", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const body = z.object({ active: z.boolean() }).parse(await c.req.json());
  const current = await wdb.getGuardrailPolicy();

  await wdb.upsert("guardrail_policies", {
    max_daily_budget: current.max_daily_budget,
    max_budget_change_pct: current.max_budget_change_pct,
    allowed_account_ids_json: JSON.stringify(current.allowed_account_ids),
    naming_pattern: current.naming_pattern,
    mandatory_utm_template: current.mandatory_utm_template,
    kill_switch_active: body.active ? 1 : 0,
    updated_at: new Date().toISOString(),
  });

  if (body.active) {
    // Pause any active plans in the workspace immediately.
    const activePlans = await wdb.all<{ id: string }>(
      `SELECT id FROM campaign_plans WHERE workspace_id = ? AND status = 'active'`,
    );
    for (const p of activePlans) {
      await wdb.updateById("campaign_plans", p.id, {
        status: "approved_paused",
        updated_at: new Date().toISOString(),
      });
    }
  }

  await wdb.logAudit({
    action: body.active ? "guardrails.kill_switch_engaged" : "guardrails.kill_switch_released",
    resourceType: "guardrail_policy",
    resourceId: wdb.workspaceId,
    summary: body.active
      ? "ENGAGED Workspace Kill Switch: paused active plans and blocked all writes"
      : "Released Workspace Kill Switch",
  });

  return c.json({ killSwitchActive: body.active });
});

app.get("/api/w/:wsId/plans", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const rows = await wdb.all<{
    id: string;
    title: string;
    channel: string;
    account_id: string;
    status: string;
    spec_json: string;
    diff_json: string;
    guardrail_report_json: string;
    max_7d_spend_exposure: number;
    drafted_by_client: string;
    external_campaign_id: string | null;
    created_at: string;
    approved_at: string | null;
    activated_at: string | null;
  }>(`SELECT * FROM campaign_plans WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 60`);

  return c.json({
    plans: rows.map((r) => ({
      id: r.id,
      title: r.title,
      channel: r.channel,
      accountId: r.account_id,
      status: r.status,
      spec: JSON.parse(r.spec_json),
      diff: JSON.parse(r.diff_json),
      guardrails: JSON.parse(r.guardrail_report_json),
      max7dSpendExposure: r.max_7d_spend_exposure,
      draftedByClient: r.drafted_by_client,
      externalCampaignId: r.external_campaign_id,
      createdAt: r.created_at,
      approvedAt: r.approved_at,
      activatedAt: r.activated_at,
    })),
  });
});

app.post("/api/w/:wsId/plans", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const spec = CampaignSpecSchema.parse(await c.req.json());
  const policy = await wdb.getGuardrailPolicy();
  const guardrails = evaluateGuardrails(spec, policy);
  const diff = buildApprovalDiff(spec);
  const id = createId("pln");
  const status = guardrails.passed ? "pending_approval" : "draft";

  await wdb.insert("campaign_plans", {
    id,
    title: spec.title,
    channel: spec.channel,
    account_id: spec.accountId,
    status,
    spec_json: JSON.stringify(spec),
    diff_json: JSON.stringify(diff),
    guardrail_report_json: JSON.stringify(guardrails),
    max_7d_spend_exposure: guardrails.max7dSpendExposure,
    drafted_by_user_id: user.id,
    drafted_by_client: "web",
  });

  await wdb.logAudit({
    action: "campaign_plan.created",
    resourceType: "campaign_plan",
    resourceId: id,
    summary: `Drafted ${spec.channel} campaign "${spec.title}" (${status})`,
    payload: { guardrails },
  });

  return c.json({ id, status, guardrails, diff }, 201);
});

// Step 1 of 2-step launch: Human Approval -> creates campaign in PAUSED state on the platform.
app.post("/api/w/:wsId/plans/:planId/approve", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const planId = c.req.param("planId");

  const plan = await wdb.first<{ id: string; status: string; spec_json: string }>(
    `SELECT id, status, spec_json FROM campaign_plans WHERE workspace_id = ? AND id = ?`,
    planId,
  );
  if (!plan) throw new NotFoundError("Campaign plan not found");

  const spec = CampaignSpecSchema.parse(JSON.parse(plan.spec_json));
  const policy = await wdb.getGuardrailPolicy();
  const guardrails = evaluateGuardrails(spec, policy);
  if (!guardrails.passed) {
    return c.json({ error: "Guardrail check failed", violations: guardrails.violations }, 400);
  }

  const execution = await executeApprovedPlanPaused({
    wdb,
    vault: getVault(c.env),
    spec,
  });

  const now = new Date().toISOString();
  await wdb.updateById("campaign_plans", planId, {
    status: "approved_paused",
    approved_by_user_id: user.id,
    approved_at: now,
    external_campaign_id: execution.externalCampaignId,
    updated_at: now,
  });

  await wdb.logAudit({
    action: "campaign_plan.approved_paused",
    resourceType: "campaign_plan",
    resourceId: planId,
    summary: `Approved "${spec.title}" and staged PAUSED (${execution.externalCampaignId})`,
    payload: { compiled: execution.compiled, liveExecuted: execution.liveExecuted },
    previousState: { status: plan.status },
  });

  return c.json({
    ok: true,
    status: "approved_paused",
    externalCampaignId: execution.externalCampaignId,
    liveExecuted: execution.liveExecuted,
  });
});

// Step 2 of 2-step launch: Explicit second human confirmation to flip PAUSED -> ACTIVE.
app.post("/api/w/:wsId/plans/:planId/activate", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const planId = c.req.param("planId");
  const policy = await wdb.getGuardrailPolicy();
  if (policy.kill_switch_active) {
    return c.json({ error: "Cannot activate while Workspace Kill Switch is active" }, 400);
  }

  const plan = await wdb.first<{ id: string; title: string; status: string; external_campaign_id: string | null }>(
    `SELECT id, title, status, external_campaign_id FROM campaign_plans WHERE workspace_id = ? AND id = ?`,
    planId,
  );
  if (!plan) throw new NotFoundError("Campaign plan not found");
  if (plan.status !== "approved_paused") {
    return c.json({ error: "Plan must be approved and staged PAUSED before activating" }, 400);
  }

  const now = new Date().toISOString();
  await wdb.updateById("campaign_plans", planId, {
    status: "active",
    activated_by_user_id: user.id,
    activated_at: now,
    updated_at: now,
  });

  await wdb.logAudit({
    action: "campaign_plan.activated",
    resourceType: "campaign_plan",
    resourceId: planId,
    summary: `Activated live campaign "${plan.title}" (${plan.external_campaign_id})`,
    previousState: { status: "approved_paused" },
  });

  return c.json({ ok: true, status: "active" });
});

app.post("/api/w/:wsId/plans/:planId/reject", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const planId = c.req.param("planId");
  await wdb.updateById("campaign_plans", planId, {
    status: "rejected",
    updated_at: new Date().toISOString(),
  });
  await wdb.logAudit({
    action: "campaign_plan.rejected",
    resourceType: "campaign_plan",
    resourceId: planId,
    summary: `Rejected campaign plan ${planId}`,
  });
  return c.json({ ok: true, status: "rejected" });
});

app.post("/api/w/:wsId/plans/:planId/rollback", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const planId = c.req.param("planId");
  await wdb.updateById("campaign_plans", planId, {
    status: "rolled_back",
    updated_at: new Date().toISOString(),
  });
  await wdb.logAudit({
    action: "campaign_plan.rolled_back",
    resourceType: "campaign_plan",
    resourceId: planId,
    summary: `Rolled back and paused campaign plan ${planId}`,
  });
  return c.json({ ok: true, status: "rolled_back" });
});

app.get("/api/w/:wsId/audit-logs", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const logs = await wdb.all(
    `SELECT id, actor_user_id, actor_client, action, resource_type, resource_id, summary, created_at
     FROM audit_logs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100`,
  );
  return c.json({ logs });
});

// ---------------------------------------------------------------------------
// 10. BYOK Keys, MCP Connections & In-App Workspace Copilot (Durable Object)
// ---------------------------------------------------------------------------
app.get("/api/w/:wsId/byok", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const keys = await wdb.all(
    `SELECT id, provider, label, key_hint, created_at FROM byok_keys WHERE workspace_id = ?`,
  );
  return c.json({ keys });
});

app.post("/api/w/:wsId/byok", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const body = z
    .object({
      provider: z.enum(["anthropic", "openai", "gemini", "openrouter"]),
      label: z.string().min(1).max(60),
      apiKey: z.string().min(8).max(300),
    })
    .parse(await c.req.json());

  const ws = await wdb.getWorkspace();
  const encrypted = await getVault(c.env).encryptForWorkspace(
    ws.id,
    ws.wrapped_dek,
    ws.kek_version,
    body.apiKey.trim(),
    `byok:${body.provider}`,
  );
  const keyHint = `${body.apiKey.slice(0, 6)}...${body.apiKey.slice(-4)}`;

  await wdb.upsert("byok_keys", {
    id: createId("key"),
    provider: body.provider,
    label: body.label.trim(),
    encrypted_api_key: encrypted,
    key_hint: keyHint,
  });

  await wdb.logAudit({
    action: "byok.saved",
    resourceType: "byok_key",
    resourceId: body.provider,
    summary: `Saved encrypted ${body.provider} BYOK key (${keyHint})`,
  });

  return c.json({ ok: true, keyHint }, 201);
});

app.delete("/api/w/:wsId/byok/:keyId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  await wdb.deleteById("byok_keys", c.req.param("keyId"));
  return c.json({ ok: true });
});

app.get("/api/mcp/tokens", async (c) => {
  const user = await requireUser(c);
  const rows = await c.env.DB.prepare(
    `SELECT id, client_name, allowed_workspace_ids_json, scope, last_used_at, expires_at, created_at
     FROM mcp_oauth_tokens
     WHERE user_id = ? AND revoked_at IS NULL
     ORDER BY created_at DESC`,
  )
    .bind(user.id)
    .all<{
      id: string;
      client_name: string;
      allowed_workspace_ids_json: string;
      scope: string;
      last_used_at: string | null;
      expires_at: string;
      created_at: string;
    }>();

  return c.json({
    tokens: (rows.results ?? []).map((t) => ({
      ...t,
      allowedWorkspaceIds: JSON.parse(t.allowed_workspace_ids_json || "[]"),
    })),
  });
});

app.delete("/api/mcp/tokens/:tokenId", async (c) => {
  const user = await requireUser(c);
  await c.env.DB.prepare(`UPDATE mcp_oauth_tokens SET revoked_at = ? WHERE id = ? AND user_id = ?`)
    .bind(new Date().toISOString(), c.req.param("tokenId"), user.id)
    .run();
  return c.json({ ok: true });
});

app.get("/api/w/:wsId/copilot/messages", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  if (!c.env.WORKSPACE_AGENT) return c.json({ messages: [] });
  const stub = c.env.WORKSPACE_AGENT.get(c.env.WORKSPACE_AGENT.idFromName(wdb.workspaceId));
  const res = await stub.fetch("https://do/messages");
  return c.json(await res.json());
});

app.post("/api/w/:wsId/copilot/messages", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const body = z.object({ message: z.string().min(1).max(2000) }).parse(await c.req.json());

  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
  const overview = await querySemanticMetrics(wdb, { startDate, endDate, groupBy: "channel", limit: 15 });
  const fatigued = await detectThreeDayFatigue(wdb, endDate);
  const creatives = await getTopCreatives(wdb, { startDate, endDate, sourceType: "all", sortBy: "roas", limit: 5 });

  const lower = body.message.toLowerCase();
  let reply = "";
  let actionLink: string | undefined;

  if (lower.includes("dashboard") || lower.includes("chart") || lower.includes("build a view")) {
    const spec = composeDashboardFromPrompt(body.message);
    const id = createId("dsh");
    await wdb.insert("dashboards", {
      id,
      title: spec.title,
      description: spec.description ?? null,
      prompt_source: body.message,
      spec_json: JSON.stringify(spec),
      pinned: 0,
      created_by: user.id,
    });
    actionLink = `/w/${wdb.workspaceId}/dashboards?id=${id}`;
    reply = `Built and saved dynamic dashboard "${spec.title}" with ${spec.widgets.length} verified semantic widgets over ${startDate} to ${endDate}.`;
  } else if (lower.includes("fatigue") || lower.includes("tired")) {
    reply =
      fatigued.length > 0
        ? `Found ${fatigued.length} fatigued creatives over the last 3 days:\n` +
          fatigued.map((f) => `- ${f.title} (${f.channel}): ${f.reason}`).join("\n")
        : `No creatives triggered the 3-day fatigue watch (rising frequency + falling CTR) as of ${endDate}.`;
  } else {
    const t = overview.totals;
    const topC = creatives[0];
    reply =
      `Verified semantic snapshot (${startDate} to ${endDate}, ${overview.currency}):\n` +
      `- Total Spend: ${t.spend.toLocaleString()} | Attributed/Blended Revenue: ${t.revenue.toLocaleString()} | Blended MER: ${t.blendedMer}x\n` +
      `- Blended CPA: ${t.cpa} | Paid CTR: ${t.ctr}% | Organic Reach: ${t.reach.toLocaleString()}\n` +
      (topC
        ? `- Top Creative: "${topC.title}" (${topC.channel}, ROAS ${topC.metrics.roas}x, Hook Rate ${topC.metrics.hookRate}%)`
        : `- No creatives synced yet. Connect a channel or upload a CSV to populate creative rankings.`);
  }

  if (c.env.WORKSPACE_AGENT) {
    const stub = c.env.WORKSPACE_AGENT.get(c.env.WORKSPACE_AGENT.idFromName(wdb.workspaceId));
    await stub.fetch("https://do/messages", {
      method: "POST",
      body: JSON.stringify({ id: createId("msg"), userId: user.id, role: "user", content: body.message }),
    });
    await stub.fetch("https://do/messages", {
      method: "POST",
      body: JSON.stringify({
        id: createId("msg"),
        userId: user.id,
        role: "assistant",
        content: reply,
        metadata: actionLink ? { actionLink } : {},
      }),
    });
  }

  return c.json({ reply, actionLink });
});

// Fallback to Cloudflare Workers Static Assets (SPA)
app.all("*", async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.text("Not found", 404);
});

// ---------------------------------------------------------------------------
// Helpers: Workspace creation, listing, and Invite acceptance
// ---------------------------------------------------------------------------
async function createWorkspaceRecord(params: {
  db: D1Database;
  vault: ReturnType<typeof getVault>;
  orgId: string;
  ownerUserId: string;
  name: string;
  labels: WorkspaceLabel[];
  currency: string;
  timezone: string;
  monthlyBudgetTarget?: number;
  targetCpa?: number;
  targetRoas?: number;
}) {
  const id = createId("ws");
  const slugBase = params.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
  const slug = `${slugBase || "workspace"}-${id.slice(-5)}`;
  const ingestToken = randomToken(18);
  const { wrappedDek, kekVersion } = await params.vault.generateWrappedWorkspaceDek(id);

  await params.db
    .prepare(
      `INSERT INTO workspaces (
        id, org_id, name, slug, labels_json, currency, timezone, ingest_email_token,
        monthly_budget_target, target_cpa, target_roas, wrapped_dek, kek_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      params.orgId,
      params.name,
      slug,
      JSON.stringify(params.labels),
      params.currency,
      params.timezone,
      ingestToken,
      params.monthlyBudgetTarget ?? null,
      params.targetCpa ?? null,
      params.targetRoas ?? null,
      wrappedDek,
      kekVersion,
    )
    .run();

  await params.db
    .prepare(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')`)
    .bind(id, params.ownerUserId)
    .run();

  await params.db
    .prepare(`INSERT INTO guardrail_policies (workspace_id) VALUES (?)`)
    .bind(id)
    .run();

  return {
    id,
    orgId: params.orgId,
    name: params.name,
    slug,
    labels: params.labels,
    currency: params.currency,
    timezone: params.timezone,
    role: "owner" as WorkspaceRole,
  };
}

async function listUserWorkspaces(db: D1Database, userId: string) {
  const rows = await db
    .prepare(
      `SELECT w.id, w.org_id, w.name, w.slug, w.labels_json, w.currency, w.timezone,
              w.ingest_email_token, w.allowed_ingest_senders_json, w.monthly_budget_target,
              w.target_cpa, w.target_roas, w.target_mer, wm.role
       FROM workspace_members wm
       JOIN workspaces w ON w.id = wm.workspace_id
       WHERE wm.user_id = ?
       ORDER BY w.created_at ASC`,
    )
    .bind(userId)
    .all<{
      id: string;
      org_id: string;
      name: string;
      slug: string;
      labels_json: string;
      currency: string;
      timezone: string;
      ingest_email_token: string;
      allowed_ingest_senders_json: string;
      monthly_budget_target: number | null;
      target_cpa: number | null;
      target_roas: number | null;
      target_mer: number | null;
      role: WorkspaceRole;
    }>();

  return (rows.results ?? []).map((r) => ({
    id: r.id,
    orgId: r.org_id,
    name: r.name,
    slug: r.slug,
    labels: JSON.parse(r.labels_json || "[]") as WorkspaceLabel[],
    currency: r.currency,
    timezone: r.timezone,
    ingestEmailToken: r.ingest_email_token,
    allowedIngestSenders: JSON.parse(r.allowed_ingest_senders_json || "[]") as string[],
    monthlyBudgetTarget: r.monthly_budget_target,
    targetCpa: r.target_cpa,
    targetRoas: r.target_roas,
    targetMer: r.target_mer,
    role: r.role,
  }));
}

async function acceptInviteForUser(
  db: D1Database,
  rawToken: string,
  userId: string,
  userEmail: string,
): Promise<string> {
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date().toISOString();
  const inv = await db
    .prepare(
      `SELECT * FROM team_invites
       WHERE token_hash = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
    )
    .bind(tokenHash, now)
    .first<{
      id: string;
      org_id: string;
      email: string;
      role: WorkspaceRole;
      scope_type: "workspaces" | "label" | "all";
      scope_values_json: string;
      invited_by: string;
    }>();

  if (!inv) {
    throw new NotFoundError("Invite link is invalid or expired");
  }
  if (inv.email.toLowerCase() !== userEmail.toLowerCase()) {
    throw new AccessDeniedError("This invite was issued to a different email address");
  }

  const scopeValues = JSON.parse(inv.scope_values_json || "[]") as string[];
  const orgWorkspaces = await db
    .prepare(`SELECT id, labels_json FROM workspaces WHERE org_id = ?`)
    .bind(inv.org_id)
    .all<{ id: string; labels_json: string }>();

  const targetIds: string[] = [];
  for (const w of orgWorkspaces.results ?? []) {
    if (inv.scope_type === "all") {
      targetIds.push(w.id);
    } else if (inv.scope_type === "workspaces" && scopeValues.includes(w.id)) {
      targetIds.push(w.id);
    } else if (inv.scope_type === "label") {
      const labels = (JSON.parse(w.labels_json || "[]") as WorkspaceLabel[]).map((l) =>
        l.name.toLowerCase(),
      );
      if (scopeValues.some((v) => labels.includes(v.toLowerCase()))) {
        targetIds.push(w.id);
      }
    }
  }

  for (const wsId of targetIds) {
    await db
      .prepare(
        `INSERT OR REPLACE INTO workspace_members (workspace_id, user_id, role, invited_by)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(wsId, userId, inv.role, inv.invited_by)
      .run();
  }

  await db.prepare(`UPDATE team_invites SET accepted_at = ? WHERE id = ?`).bind(now, inv.id).run();
  if (!targetIds[0]) throw new NotFoundError("No matching workspaces found for invite");
  return targetIds[0];
}

// ---------------------------------------------------------------------------
// Cloudflare Worker Export (fetch + scheduled cron + email worker)
// ---------------------------------------------------------------------------
export default {
  fetch: app.fetch,
  async scheduled(controller: ScheduledController, env: EnvBindings, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
        const endDate = new Date().toISOString().slice(0, 10);
        const startDate = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
        const workspaces = await env.DB.prepare(`SELECT id FROM workspaces`).all<{ id: string }>();
        for (const ws of workspaces.results ?? []) {
          const wdb = WorkspaceDB.openSystem(env.DB, ws.id, `cron:${controller.cron}`);
          const fatigued = await detectThreeDayFatigue(wdb, endDate);
          if (fatigued.length > 0 && env.WORKSPACE_AGENT) {
            const stub = env.WORKSPACE_AGENT.get(env.WORKSPACE_AGENT.idFromName(ws.id));
            for (const f of fatigued) {
              await stub.fetch("https://do/alerts", {
                method: "POST",
                body: JSON.stringify({
                  id: `fat_${f.creativeId}_${endDate}`,
                  kind: "fatigue",
                  title: `Creative fatigue: ${f.title}`,
                  detail: f.reason,
                }),
              });
            }
          }
          void startDate;
        }
      })(),
    );
  },
  async email(message: ForwardableEmailMessage, env: EnvBindings, ctx: ExecutionContext) {
    ctx.waitUntil(handleInboundEmail(message, env));
  },
};
