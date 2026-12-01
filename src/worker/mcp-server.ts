import type { Context } from "hono";
import { CONNECTOR_CATALOG } from "../connectors/base.ts";
import { createId, randomToken, sha256Base64Url, sha256Hex } from "../core/crypto.ts";
import { composeDashboardFromPrompt, DashboardSpecSchema } from "../core/dashboard-spec.ts";
import { buildApprovalDiff, CampaignSpecSchema, evaluateGuardrails } from "../core/guardrails.ts";
import {
  detectThreeDayFatigue,
  explainMetricChange,
  getAudienceBreakdowns,
  getTopCreatives,
  querySemanticMetrics,
} from "../core/semantic.ts";
import type { EnvBindings } from "../core/types.ts";
import { AccessDeniedError, WorkspaceDB } from "../core/workspace-db.ts";
import { getSessionUser } from "./auth.ts";

// Layered Remote MCP Server (Streamable HTTP + OAuth 2.1 Protected Resource Metadata).
// Exposes 10 core tools with progressive discovery, strictly pinned to the workspaces
// selected by the user during OAuth consent.

export const MCP_CORE_TOOLS = [
  {
    name: "list_workspaces_and_accounts",
    description: "List workspaces authorized for this MCP connection along with their labels, currency, and connected channels.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "query_metrics",
    description: "Query verified cross-channel paid, organic, web, and revenue metrics from the semantic layer (never raw SQL).",
    inputSchema: {
      type: "object",
      required: ["workspaceId", "startDate", "endDate"],
      properties: {
        workspaceId: { type: "string" },
        startDate: { type: "string", description: "YYYY-MM-DD" },
        endDate: { type: "string", description: "YYYY-MM-DD" },
        channels: { type: "array", items: { type: "string" } },
        sourceTypes: { type: "array", items: { type: "string", enum: ["paid", "organic", "web", "revenue"] } },
        groupBy: { type: "string", enum: ["date", "channel", "campaign", "creative", "source_type", "none"] },
      },
    },
  },
  {
    name: "top_creatives",
    description: "Rank paid and organic creatives side by side with ROAS, CPA, hook rate, hold rate, fatigue flags, and AI vision tags.",
    inputSchema: {
      type: "object",
      required: ["workspaceId", "startDate", "endDate"],
      properties: {
        workspaceId: { type: "string" },
        startDate: { type: "string" },
        endDate: { type: "string" },
        sourceType: { type: "string", enum: ["all", "paid", "organic"] },
        channel: { type: "string" },
        tagFilter: { type: "string" },
        sortBy: { type: "string", enum: ["spend", "roas", "cpa", "hookRate", "ctr", "organicEngagementRate"] },
      },
    },
  },
  {
    name: "explain_change",
    description: "Root-cause decomposition of CPA/ROAS shifts across CPM, CTR, and CVR plus top moving campaigns.",
    inputSchema: {
      type: "object",
      required: ["workspaceId", "currentStart", "currentEnd", "previousStart", "previousEnd"],
      properties: {
        workspaceId: { type: "string" },
        currentStart: { type: "string" },
        currentEnd: { type: "string" },
        previousStart: { type: "string" },
        previousEnd: { type: "string" },
        channel: { type: "string" },
      },
    },
  },
  {
    name: "audience_breakdown",
    description: "Platform-reported audience and placement breakdowns (placement, geo, age_gender, targeting, landing_page) with saturation flags.",
    inputSchema: {
      type: "object",
      required: ["workspaceId", "startDate", "endDate", "dimensionType"],
      properties: {
        workspaceId: { type: "string" },
        startDate: { type: "string" },
        endDate: { type: "string" },
        dimensionType: { type: "string", enum: ["placement", "geo", "age_gender", "targeting", "landing_page"] },
        channel: { type: "string" },
      },
    },
  },
  {
    name: "find_boost_candidates",
    description: "Find high-performing organic posts with $0 paid spend that outperform workspace median engagement, plus 3-day creative fatigue alerts.",
    inputSchema: {
      type: "object",
      required: ["workspaceId", "startDate", "endDate"],
      properties: {
        workspaceId: { type: "string" },
        startDate: { type: "string" },
        endDate: { type: "string" },
      },
    },
  },
  {
    name: "render_dashboard",
    description: "Generate, validate, and save a live interactive dashboard from a natural-language prompt or spec, returning a shareable URL.",
    inputSchema: {
      type: "object",
      required: ["workspaceId", "prompt"],
      properties: {
        workspaceId: { type: "string" },
        prompt: { type: "string" },
        title: { type: "string" },
      },
    },
  },
  {
    name: "draft_campaign",
    description: "Draft a validated cross-channel campaign plan checked against workspace budget caps, naming rules, and UTMs. Always lands in the Approval Queue (never spends live budget directly, so read-only MCP clients like ChatGPT Pro also get the full workflow).",
    inputSchema: {
      type: "object",
      required: ["workspaceId", "spec"],
      properties: {
        workspaceId: { type: "string" },
        spec: { type: "object", description: "Unified CampaignSpec object" },
      },
    },
  },
  {
    name: "request_approval",
    description: "Submit an existing draft campaign plan to the Human Approval Queue and return the direct approval review link.",
    inputSchema: {
      type: "object",
      required: ["workspaceId", "planId"],
      properties: {
        workspaceId: { type: "string" },
        planId: { type: "string" },
      },
    },
  },
  {
    name: "discover_channel_tools",
    description: "Progressive discovery: inspect supported connectors, official Meta/TikTok MCP write routes, guardrail policies, and recent campaign plan statuses.",
    inputSchema: {
      type: "object",
      required: ["workspaceId"],
      properties: {
        workspaceId: { type: "string" },
      },
    },
  },
];

interface VerifiedMcpToken {
  tokenId: string;
  userId: string;
  userEmail: string;
  clientName: string;
  allowedWorkspaceIds: string[];
  scope: "read" | "draft";
}

async function verifyMcpBearer(env: EnvBindings, authHeader: string | undefined): Promise<VerifiedMcpToken | null> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const raw = authHeader.slice(7).trim();
  const tokenHash = await sha256Hex(raw);
  const now = new Date().toISOString();

  const row = await env.DB.prepare(
    `SELECT t.id, t.user_id, u.email, t.client_name, t.allowed_workspace_ids_json, t.scope
     FROM mcp_oauth_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ? AND t.revoked_at IS NULL AND t.expires_at > ?`,
  )
    .bind(tokenHash, now)
    .first<{
      id: string;
      user_id: string;
      email: string;
      client_name: string;
      allowed_workspace_ids_json: string;
      scope: "read" | "draft";
    }>();

  if (!row) return null;

  await env.DB.prepare(`UPDATE mcp_oauth_tokens SET last_used_at = ? WHERE id = ?`)
    .bind(now, row.id)
    .run();

  return {
    tokenId: row.id,
    userId: row.user_id,
    userEmail: row.email,
    clientName: row.client_name,
    allowedWorkspaceIds: JSON.parse(row.allowed_workspace_ids_json || "[]") as string[],
    scope: row.scope,
  };
}

export function getBaseUrl(c: Context<{ Bindings: EnvBindings }>): string {
  return (c.env.APP_BASE_URL || new URL(c.req.url).origin).replace(/\/$/, "");
}

export function handleProtectedResourceMetadata(c: Context<{ Bindings: EnvBindings }>) {
  const base = getBaseUrl(c);
  return c.json({
    resource: `${base}/mcp`,
    authorization_servers: [base],
    scopes_supported: ["read", "draft"],
    bearer_methods_supported: ["header"],
  });
}

export function handleAuthorizationServerMetadata(c: Context<{ Bindings: EnvBindings }>) {
  const base = getBaseUrl(c);
  return c.json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: ["read", "draft"],
    token_endpoint_auth_methods_supported: ["none"],
  });
}

export async function handleOAuthRegister(c: Context<{ Bindings: EnvBindings }>) {
  const body = (await c.req.json()) as { client_name?: string; redirect_uris?: string[] };
  const clientId = createId("mcpcli");
  const clientName = (body.client_name || "MCP Client").slice(0, 80);
  const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];

  await c.env.DB.prepare(
    `INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris_json) VALUES (?, ?, ?)`,
  )
    .bind(clientId, clientName, JSON.stringify(redirectUris))
    .run();

  return c.json(
    {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: "none",
    },
    201,
  );
}

// Renders workspace-pinned OAuth 2.1 consent page so the user selects EXACT workspaces for this LLM client.
export async function handleOAuthAuthorizeGet(c: Context<{ Bindings: EnvBindings }>) {
  const user = await getSessionUser(c);
  const url = new URL(c.req.url);
  if (!user) {
    const returnTo = encodeURIComponent(url.pathname + url.search);
    return c.redirect(`/login?next=${returnTo}`);
  }

  const clientId = url.searchParams.get("client_id") || "unknown";
  const redirectUri = url.searchParams.get("redirect_uri") || "";
  const state = url.searchParams.get("state") || "";
  const codeChallenge = url.searchParams.get("code_challenge") || "";
  const codeChallengeMethod = url.searchParams.get("code_challenge_method") || "S256";

  const workspaces = await c.env.DB.prepare(
    `SELECT w.id, w.name, w.labels_json, wm.role
     FROM workspace_members wm
     JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.user_id = ?
     ORDER BY w.name ASC`,
  )
    .bind(user.id)
    .all<{ id: string; name: string; labels_json: string; role: string }>();

  const rowsHtml = (workspaces.results ?? [])
    .map(
      (w) => `
      <label style="display:flex;align-items:center;gap:10px;padding:12px;border:1px solid #D6CFC4;border-radius:8px;margin-bottom:8px;cursor:pointer;background:#FFFDF9;">
        <input type="checkbox" name="workspace_ids" value="${w.id}" checked style="width:18px;height:18px;" />
        <span style="font-weight:600;color:#1C1917;">${escapeHtml(w.name)}</span>
        <span style="margin-left:auto;font-size:12px;color:#57534E;">Role: ${escapeHtml(w.role)}</span>
      </label>`,
    )
    .join("");

  return c.html(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Authorize MCP Access - Ads Talk</title>
</head>
<body style="font-family:system-ui,-apple-system,sans-serif;background:#F8F5F0;color:#1C1917;margin:0;padding:32px 16px;">
  <main style="max-width:520px;margin:0 auto;background:#FFFDF9;border:1px solid #E5DFD5;border-radius:10px;padding:28px;">
    <h1 style="margin:0 0 8px;font-size:24px;">Authorize AI Assistant Access</h1>
    <p style="margin:0 0 20px;color:#57534E;line-height:1.5;">
      Signed in as <strong>${escapeHtml(user.email)}</strong>. Select the exact workspaces this MCP client (${escapeHtml(clientId)}) is allowed to access. Live ad spend always requires a manual click inside Ads Talk.
    </p>
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="client_id" value="${escapeHtml(clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
      <input type="hidden" name="state" value="${escapeHtml(state)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(codeChallengeMethod)}" />
      <fieldset style="border:0;padding:0;margin:0 0 18px;">
        <legend style="font-weight:600;margin-bottom:10px;">Allowed Workspaces</legend>
        ${rowsHtml || "<p>No workspaces found. Create a workspace in Ads Talk first.</p>"}
      </fieldset>
      <fieldset style="border:0;padding:0;margin:0 0 24px;">
        <legend style="font-weight:600;margin-bottom:8px;">Permission Scope</legend>
        <label style="display:block;margin-bottom:6px;cursor:pointer;">
          <input type="radio" name="scope" value="draft" checked /> Read metrics + Draft campaign plans (human approval required to launch)
        </label>
        <label style="display:block;cursor:pointer;">
          <input type="radio" name="scope" value="read" /> Read-only analytics and dashboards
        </label>
      </fieldset>
      <button type="submit" style="width:100%;padding:12px 16px;background:#C2410C;color:#FFFFFF;border:0;border-radius:6px;font-weight:600;font-size:15px;cursor:pointer;">
        Grant Workspace-Scoped Access
      </button>
    </form>
  </main>
</body>
</html>`);
}

export async function handleOAuthAuthorizePost(c: Context<{ Bindings: EnvBindings }>) {
  const user = await getSessionUser(c);
  if (!user) return c.json({ error: "Authentication required" }, 401);

  const form = await c.req.formData();
  const clientId = String(form.get("client_id") || "unknown");
  const redirectUri = String(form.get("redirect_uri") || "");
  const state = String(form.get("state") || "");
  const codeChallenge = String(form.get("code_challenge") || "");
  const codeChallengeMethod = String(form.get("code_challenge_method") || "S256");
  const scope = form.get("scope") === "read" ? "read" : "draft";
  const selectedIds = form.getAll("workspace_ids").map(String);

  // Verify user actually owns/belongs to every selected workspace before issuing code.
  const memberRows = await c.env.DB.prepare(
    `SELECT workspace_id FROM workspace_members WHERE user_id = ?`,
  )
    .bind(user.id)
    .all<{ workspace_id: string }>();
  const validSet = new Set((memberRows.results ?? []).map((r) => r.workspace_id));
  const allowedWorkspaceIds = selectedIds.filter((id) => validSet.has(id));

  if (allowedWorkspaceIds.length === 0) {
    return c.json({ error: "Select at least one valid workspace" }, 400);
  }

  const rawCode = randomToken(32);
  const codeHash = await sha256Hex(rawCode);
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO mcp_oauth_codes (
      code_hash, client_id, user_id, allowed_workspace_ids_json, scope,
      code_challenge, code_challenge_method, redirect_uri, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      codeHash,
      clientId,
      user.id,
      JSON.stringify(allowedWorkspaceIds),
      scope,
      codeChallenge || null,
      codeChallengeMethod || null,
      redirectUri,
      expiresAt,
    )
    .run();

  const target = new URL(redirectUri);
  target.searchParams.set("code", rawCode);
  if (state) target.searchParams.set("state", state);
  return c.redirect(target.toString());
}

export async function handleOAuthToken(c: Context<{ Bindings: EnvBindings }>) {
  const contentType = c.req.header("content-type") || "";
  let params: Record<string, string> = {};
  if (contentType.includes("application/json")) {
    params = (await c.req.json()) as Record<string, string>;
  } else {
    const form = await c.req.formData();
    for (const [k, v] of form.entries()) params[k] = String(v);
  }

  const code = params.code;
  const codeVerifier = params.code_verifier;
  if (!code) return c.json({ error: "invalid_request" }, 400);

  const codeHash = await sha256Hex(code);
  const now = new Date().toISOString();
  const row = await c.env.DB.prepare(
    `SELECT * FROM mcp_oauth_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?`,
  )
    .bind(codeHash, now)
    .first<{
      code_hash: string;
      client_id: string;
      user_id: string;
      allowed_workspace_ids_json: string;
      scope: "read" | "draft";
      code_challenge: string | null;
      redirect_uri: string;
    }>();

  if (!row) return c.json({ error: "invalid_grant" }, 400);

  if (row.code_challenge) {
    if (!codeVerifier) return c.json({ error: "invalid_grant", error_description: "PKCE verifier required" }, 400);
    const derived = await sha256Base64Url(codeVerifier);
    if (derived !== row.code_challenge) {
      return c.json({ error: "invalid_grant", error_description: "PKCE verification failed" }, 400);
    }
  }

  await c.env.DB.prepare(`UPDATE mcp_oauth_codes SET used_at = ? WHERE code_hash = ?`)
    .bind(now, codeHash)
    .run();

  const clientRow = await c.env.DB.prepare(`SELECT client_name FROM mcp_oauth_clients WHERE client_id = ?`)
    .bind(row.client_id)
    .first<{ client_name: string }>();

  const accessToken = `adstalk_mcp_${randomToken(32)}`;
  const tokenHash = await sha256Hex(accessToken);
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO mcp_oauth_tokens (
      id, token_hash, client_id, client_name, user_id, allowed_workspace_ids_json, scope, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      createId("mcptok"),
      tokenHash,
      row.client_id,
      clientRow?.client_name || row.client_id,
      row.user_id,
      row.allowed_workspace_ids_json,
      row.scope,
      expiresAt,
    )
    .run();

  return c.json({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: 30 * 24 * 60 * 60,
    scope: row.scope,
  });
}

// Streamable HTTP JSON-RPC MCP endpoint.
export async function handleMcpRpc(c: Context<{ Bindings: EnvBindings }>) {
  const token = await verifyMcpBearer(c.env, c.req.header("authorization"));
  if (!token) {
    const base = getBaseUrl(c);
    c.header(
      "WWW-Authenticate",
      `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
    );
    return c.json({ error: "Unauthorized: connect via OAuth 2.1" }, 401);
  }

  const body = (await c.req.json()) as {
    jsonrpc: string;
    id?: string | number | null;
    method: string;
    params?: Record<string, unknown>;
  };

  if (body.method === "initialize") {
    return c.json({
      jsonrpc: "2.0",
      id: body.id ?? null,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "ads-talk-mcp", version: "1.0.0" },
      },
    });
  }

  if (body.method === "tools/list") {
    return c.json({
      jsonrpc: "2.0",
      id: body.id ?? null,
      result: { tools: MCP_CORE_TOOLS },
    });
  }

  if (body.method === "tools/call") {
    const toolName = String(body.params?.name || "");
    const args = (body.params?.arguments as Record<string, unknown>) || {};
    try {
      const output = await executeMcpTool(c, token, toolName, args);
      return c.json({
        jsonrpc: "2.0",
        id: body.id ?? null,
        result: {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Tool execution failed";
      const code = err instanceof AccessDeniedError ? -32003 : -32000;
      return c.json({
        jsonrpc: "2.0",
        id: body.id ?? null,
        error: { code, message: msg },
      });
    }
  }

  return c.json({
    jsonrpc: "2.0",
    id: body.id ?? null,
    error: { code: -32601, message: `Unsupported method: ${body.method}` },
  });
}

async function executeMcpTool(
  c: Context<{ Bindings: EnvBindings }>,
  token: VerifiedMcpToken,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const base = getBaseUrl(c);

  if (toolName === "list_workspaces_and_accounts") {
    if (token.allowedWorkspaceIds.length === 0) return { workspaces: [] };
    const placeholders = token.allowedWorkspaceIds.map(() => "?").join(", ");
    const rows = await c.env.DB.prepare(
      `SELECT w.id, w.name, w.labels_json, w.currency, w.timezone, wm.role
       FROM workspace_members wm
       JOIN workspaces w ON w.id = wm.workspace_id
       WHERE wm.user_id = ? AND w.id IN (${placeholders})`,
    )
      .bind(token.userId, ...token.allowedWorkspaceIds)
      .all<{
        id: string;
        name: string;
        labels_json: string;
        currency: string;
        timezone: string;
        role: string;
      }>();

    const workspaces = [];
    for (const w of rows.results ?? []) {
      const conns = await c.env.DB.prepare(
        `SELECT id, channel, auth_mode, status, account_id, account_name, last_synced_at
         FROM connections WHERE workspace_id = ?`,
      )
        .bind(w.id)
        .all();
      workspaces.push({
        id: w.id,
        name: w.name,
        labels: JSON.parse(w.labels_json || "[]"),
        currency: w.currency,
        timezone: w.timezone,
        role: w.role,
        connections: conns.results ?? [],
      });
    }
    return { scope: token.scope, workspaces };
  }

  const workspaceId = String(args.workspaceId || "");
  if (!workspaceId) throw new Error("workspaceId is required");

  // Enforces BOTH workspace-pinned OAuth grant AND live workspace_members RBAC!
  const wdb = await WorkspaceDB.open(c.env.DB, {
    userId: token.userId,
    userEmail: token.userEmail,
    workspaceId,
    actorClient: `mcp:${token.clientName}`,
    allowedWorkspaceIds: token.allowedWorkspaceIds,
    mcpScope: token.scope,
  });

  switch (toolName) {
    case "query_metrics":
      return querySemanticMetrics(wdb, {
        startDate: String(args.startDate),
        endDate: String(args.endDate),
        channels: Array.isArray(args.channels) ? args.channels.map(String) : undefined,
        sourceTypes: Array.isArray(args.sourceTypes)
          ? (args.sourceTypes as Array<"paid" | "organic" | "web" | "revenue">)
          : undefined,
        groupBy: (args.groupBy as "date" | "channel" | "campaign" | "creative" | "source_type" | "none") || "date",
        limit: 60,
      });

    case "top_creatives":
      return getTopCreatives(wdb, {
        startDate: String(args.startDate),
        endDate: String(args.endDate),
        sourceType: (args.sourceType as "all" | "paid" | "organic") || "all",
        channel: args.channel ? String(args.channel) : undefined,
        tagFilter: args.tagFilter ? String(args.tagFilter) : undefined,
        sortBy: (args.sortBy as "spend" | "roas" | "cpa" | "hookRate" | "ctr" | "organicEngagementRate") || "spend",
      });

    case "explain_change":
      return explainMetricChange(wdb, {
        currentStart: String(args.currentStart),
        currentEnd: String(args.currentEnd),
        previousStart: String(args.previousStart),
        previousEnd: String(args.previousEnd),
        channel: args.channel ? String(args.channel) : undefined,
      });

    case "audience_breakdown":
      return getAudienceBreakdowns(wdb, {
        startDate: String(args.startDate),
        endDate: String(args.endDate),
        dimensionType: args.dimensionType as "placement" | "geo" | "age_gender" | "targeting" | "landing_page",
        channel: args.channel ? String(args.channel) : undefined,
      });

    case "find_boost_candidates": {
      const creatives = await getTopCreatives(wdb, {
        startDate: String(args.startDate),
        endDate: String(args.endDate),
        sourceType: "organic",
        sortBy: "organicEngagementRate",
      });
      const fatigued = await detectThreeDayFatigue(wdb, String(args.endDate));
      return {
        boostCandidates: creatives.filter((item) => item.boostCandidate),
        fatigueWatch: fatigued,
      };
    }

    case "render_dashboard": {
      const prompt = String(args.prompt || "Executive Marketing Snapshot");
      const spec = DashboardSpecSchema.parse(composeDashboardFromPrompt(prompt));
      if (args.title) spec.title = String(args.title).slice(0, 120);
      const id = createId("dsh");
      await wdb.insert("dashboards", {
        id,
        title: spec.title,
        description: spec.description ?? null,
        prompt_source: prompt,
        spec_json: JSON.stringify(spec),
        pinned: 0,
        created_by: token.userId,
      });
      await wdb.logAudit({
        action: "dashboard.generated_mcp",
        resourceType: "dashboard",
        resourceId: id,
        summary: `Generated dynamic dashboard "${spec.title}" via MCP`,
      });
      return {
        dashboardId: id,
        title: spec.title,
        liveUrl: `${base}/w/${workspaceId}/dashboards?id=${id}`,
        spec,
      };
    }

    case "draft_campaign": {
      wdb.requireRole("editor");
      wdb.requireMcpWriteDraft();
      const spec = CampaignSpecSchema.parse(args.spec);
      const policy = await wdb.getGuardrailPolicy();
      const guardrails = evaluateGuardrails(spec, policy);
      const diff = buildApprovalDiff(spec);
      const planId = createId("pln");
      const status = guardrails.passed ? "pending_approval" : "draft";

      await wdb.insert("campaign_plans", {
        id: planId,
        title: spec.title,
        channel: spec.channel,
        account_id: spec.accountId,
        status,
        spec_json: JSON.stringify(spec),
        diff_json: JSON.stringify(diff),
        guardrail_report_json: JSON.stringify(guardrails),
        max_7d_spend_exposure: guardrails.max7dSpendExposure,
        drafted_by_user_id: token.userId,
        drafted_by_client: `mcp:${token.clientName}`,
      });

      await wdb.logAudit({
        action: "campaign_plan.drafted_mcp",
        resourceType: "campaign_plan",
        resourceId: planId,
        summary: `Drafted ${spec.channel} plan "${spec.title}" (7d max exposure ${guardrails.max7dSpendExposure} ${spec.currency})`,
        payload: { guardrails, status },
      });

      return {
        planId,
        status,
        guardrails,
        approvalUrl: `${base}/w/${workspaceId}/approvals?plan=${planId}`,
        nextStep: guardrails.passed
          ? "Open the approvalUrl in Ads Talk and click 'Approve & Create PAUSED' to stage it in the ad account."
          : "Resolve guardrail violations before queuing for approval.",
      };
    }

    case "request_approval": {
      wdb.requireRole("editor");
      wdb.requireMcpWriteDraft();
      const planId = String(args.planId || "");
      const plan = await wdb.first<{ id: string; status: string; guardrail_report_json: string }>(
        `SELECT id, status, guardrail_report_json FROM campaign_plans WHERE workspace_id = ? AND id = ?`,
        planId,
      );
      if (!plan) throw new Error("Plan not found in this workspace");
      const guard = JSON.parse(plan.guardrail_report_json) as { passed: boolean; violations: string[] };
      if (!guard.passed) {
        return { ok: false, violations: guard.violations };
      }
      await wdb.updateById("campaign_plans", planId, {
        status: "pending_approval",
        updated_at: new Date().toISOString(),
      });
      return {
        ok: true,
        planId,
        approvalUrl: `${base}/w/${workspaceId}/approvals?plan=${planId}`,
      };
    }

    case "discover_channel_tools": {
      const policy = await wdb.getGuardrailPolicy();
      const recentPlans = await wdb.all(
        `SELECT id, title, channel, status, max_7d_spend_exposure, created_at
         FROM campaign_plans WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 10`,
      );
      return {
        connectors: CONNECTOR_CATALOG.map((c) => ({
          id: c.id,
          name: c.name,
          category: c.category,
          supportsCampaignWrite: c.supportsCampaignWrite,
          officialMcpEndpoint: c.officialMcpEndpoint ?? null,
        })),
        guardrails: policy,
        recentPlans,
      };
    }

    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
