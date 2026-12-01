import type { Context } from "hono";
import { createId, randomToken, sha256Base64Url, sha256Hex, timingSafeEqual } from "../../core/crypto.ts";
import type { EnvBindings } from "../../core/types.ts";
import { getSessionUser, parseCookie, SESSION_COOKIE } from "../auth.ts";
import {
  ACCESS_TOKEN_TTL_SEC,
  AUTH_CODE_TTL_SEC,
  escapeHtml,
  isLoopbackRedirect,
  isValidCodeChallenge,
  matchRedirectUri,
  MCP_SCOPES,
  type McpScope,
  normalizeResource,
  parseBasicAuth,
  parseScopeParam,
  REFRESH_TOKEN_TTL_SEC,
  TOKEN_ENDPOINT_AUTH_METHODS,
  type TokenEndpointAuthMethod,
  validateRegistration,
  verifyPkceS256,
} from "./oauth-core.ts";

type Ctx = Context<{ Bindings: EnvBindings }>;

export function getBaseUrl(c: Ctx): string {
  return (c.env.APP_BASE_URL || new URL(c.req.url).origin).replace(/\/$/, "");
}

export function mcpResourceUrl(c: Ctx): string {
  return `${getBaseUrl(c)}/mcp`;
}

export function protectedResourceMetadataUrl(c: Ctx): string {
  return `${getBaseUrl(c)}/.well-known/oauth-protected-resource/mcp`;
}

// ---------------------------------------------------------------------------
// Discovery documents (RFC 9728 and RFC 8414)
// ---------------------------------------------------------------------------

export function handleProtectedResourceMetadata(c: Ctx) {
  const base = getBaseUrl(c);
  c.header("Cache-Control", "public, max-age=300");
  return c.json({
    resource: `${base}/mcp`,
    authorization_servers: [base],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Ads Talk",
    resource_documentation: `${base}/`,
  });
}

export function handleAuthorizationServerMetadata(c: Ctx) {
  const base = getBaseUrl(c);
  c.header("Cache-Control", "public, max-age=300");
  return c.json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: [...TOKEN_ENDPOINT_AUTH_METHODS],
    revocation_endpoint_auth_methods_supported: [...TOKEN_ENDPOINT_AUTH_METHODS],
    scopes_supported: [...MCP_SCOPES],
    authorization_response_iss_parameter_supported: true,
  });
}

// ---------------------------------------------------------------------------
// Dynamic client registration (RFC 7591)
// ---------------------------------------------------------------------------

export async function handleOAuthRegister(c: Ctx) {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_client_metadata", error_description: "Body must be a JSON object" }, 400);
  }
  const result = validateRegistration(body);
  if (!result.ok) {
    return c.json({ error: result.errorCode ?? "invalid_client_metadata", error_description: result.error }, 400);
  }
  const reg = result.value;
  const clientId = createId("mcpcli");
  let clientSecret: string | null = null;
  let clientSecretHash: string | null = null;
  if (reg.tokenEndpointAuthMethod !== "none") {
    clientSecret = `adstalk_cs_${randomToken(32)}`;
    clientSecretHash = await sha256Hex(clientSecret);
  }

  await c.env.DB.prepare(
    `INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris_json, token_endpoint_auth_method, client_secret_hash)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(clientId, reg.clientName, JSON.stringify(reg.redirectUris), reg.tokenEndpointAuthMethod, clientSecretHash)
    .run();

  c.header("Cache-Control", "no-store");
  return c.json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
      client_name: reg.clientName,
      redirect_uris: reg.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: reg.tokenEndpointAuthMethod,
    },
    201,
  );
}

// ---------------------------------------------------------------------------
// Authorization endpoint + consent
// ---------------------------------------------------------------------------

interface ClientRow {
  client_id: string;
  client_name: string;
  redirect_uris_json: string;
  token_endpoint_auth_method: TokenEndpointAuthMethod | null;
  client_secret_hash: string | null;
}

async function loadClient(db: D1Database, clientId: string): Promise<ClientRow | null> {
  if (!clientId || clientId.length > 200) return null;
  return db
    .prepare(
      `SELECT client_id, client_name, redirect_uris_json, token_endpoint_auth_method, client_secret_hash
       FROM mcp_oauth_clients WHERE client_id = ?`,
    )
    .bind(clientId)
    .first<ClientRow>();
}

function registeredRedirects(client: ClientRow): string[] {
  try {
    const parsed = JSON.parse(client.redirect_uris_json || "[]");
    return Array.isArray(parsed) ? parsed.filter((u): u is string => typeof u === "string") : [];
  } catch {
    return [];
  }
}

interface AuthorizeParams {
  clientId: string;
  redirectUri: string;
  state: string;
  responseType: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  resource: string;
  scope: string;
}

function readAuthorizeParams(get: (k: string) => string | null): AuthorizeParams {
  return {
    clientId: get("client_id") ?? "",
    redirectUri: get("redirect_uri") ?? "",
    state: get("state") ?? "",
    responseType: get("response_type") ?? "",
    codeChallenge: get("code_challenge") ?? "",
    codeChallengeMethod: get("code_challenge_method") ?? "",
    resource: get("resource") ?? "",
    scope: get("scope") ?? "",
  };
}

type AuthorizeCheck =
  | { kind: "fatal"; message: string }
  | { kind: "redirect_error"; error: string; description: string }
  | { kind: "ok"; client: ClientRow; resource: string | null };

// Client and redirect problems are shown to the user and NEVER redirected (open redirect / code leak).
// Everything else is reported back to the (now trusted) redirect URI per RFC 6749 4.1.2.1.
async function checkAuthorizeRequest(c: Ctx, p: AuthorizeParams): Promise<AuthorizeCheck> {
  if (!p.clientId) return { kind: "fatal", message: "The request is missing client_id." };
  const client = await loadClient(c.env.DB, p.clientId);
  if (!client) return { kind: "fatal", message: "This application is not registered with Ads Talk." };
  if (!p.redirectUri) return { kind: "fatal", message: "The request is missing redirect_uri." };
  if (!matchRedirectUri(p.redirectUri, registeredRedirects(client))) {
    return { kind: "fatal", message: "The redirect address does not match the one this application registered." };
  }
  if (p.responseType !== "code") {
    return { kind: "redirect_error", error: "unsupported_response_type", description: "response_type must be code" };
  }
  if (!isValidCodeChallenge(p.codeChallenge, p.codeChallengeMethod)) {
    return {
      kind: "redirect_error",
      error: "invalid_request",
      description: "PKCE is required: send code_challenge with code_challenge_method=S256",
    };
  }
  const resource = normalizeResource(p.resource, getBaseUrl(c));
  if (resource === null) {
    return { kind: "redirect_error", error: "invalid_target", description: "Unknown resource" };
  }
  return { kind: "ok", client, resource: resource ?? null };
}

function buildClientRedirect(c: Ctx, redirectUri: string, params: Record<string, string>): string {
  const target = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v) target.searchParams.set(k, v);
  }
  target.searchParams.set("iss", getBaseUrl(c));
  return target.toString();
}

async function consentCsrfToken(c: Ctx): Promise<string | null> {
  const raw = parseCookie(c.req.header("cookie"), SESSION_COOKIE);
  if (!raw) return null;
  return sha256Base64Url(`mcp-consent-v1:${raw}`);
}

export async function handleOAuthAuthorizeGet(c: Ctx) {
  const url = new URL(c.req.url);
  const p = readAuthorizeParams((k) => url.searchParams.get(k));
  const check = await checkAuthorizeRequest(c, p);
  if (check.kind === "fatal") return renderErrorPage(c, check.message);
  if (check.kind === "redirect_error") {
    return c.redirect(
      buildClientRedirect(c, p.redirectUri, { error: check.error, error_description: check.description, state: p.state }),
    );
  }

  const user = await getSessionUser(c);
  if (!user) {
    return c.redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  }
  return renderConsentPage(c, user, check.client, p, null);
}

export async function handleOAuthAuthorizePost(c: Ctx) {
  const user = await getSessionUser(c);
  if (!user) return renderErrorPage(c, "Your session has expired. Start the connection again from your AI assistant.", 401);

  const form = await c.req.formData();
  const expectedCsrf = await consentCsrfToken(c);
  const sentCsrf = String(form.get("csrf_token") ?? "");
  if (!expectedCsrf || !sentCsrf || !(await timingSafeEqual(expectedCsrf, sentCsrf))) {
    return renderErrorPage(c, "This consent form expired or was not submitted from Ads Talk. Start again.", 403);
  }

  const p = readAuthorizeParams((k) => {
    const v = form.get(k);
    return typeof v === "string" ? v : null;
  });
  const check = await checkAuthorizeRequest(c, p);
  if (check.kind === "fatal") return renderErrorPage(c, check.message);
  if (check.kind === "redirect_error") {
    return c.redirect(
      buildClientRedirect(c, p.redirectUri, { error: check.error, error_description: check.description, state: p.state }),
    );
  }

  if (form.get("decision") !== "allow") {
    return c.redirect(
      buildClientRedirect(c, p.redirectUri, {
        error: "access_denied",
        error_description: "The user denied access",
        state: p.state,
      }),
    );
  }

  const scope: McpScope = form.get("grant_scope") === "draft" ? "draft" : "read";
  const selectedIds = form.getAll("workspace_ids").map(String);
  const memberRows = await c.env.DB.prepare(`SELECT workspace_id FROM workspace_members WHERE user_id = ?`)
    .bind(user.id)
    .all<{ workspace_id: string }>();
  const validSet = new Set((memberRows.results ?? []).map((r) => r.workspace_id));
  const allowedWorkspaceIds = [...new Set(selectedIds.filter((id) => validSet.has(id)))];
  if (allowedWorkspaceIds.length === 0) {
    return renderConsentPage(c, user, check.client, p, "Select at least one workspace.");
  }

  const rawCode = randomToken(32);
  const codeHash = await sha256Hex(rawCode);
  const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_SEC * 1000).toISOString();
  await c.env.DB.prepare(
    `INSERT INTO mcp_oauth_codes (
      code_hash, client_id, user_id, allowed_workspace_ids_json, scope,
      code_challenge, code_challenge_method, redirect_uri, resource, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'S256', ?, ?, ?)`,
  )
    .bind(
      codeHash,
      check.client.client_id,
      user.id,
      JSON.stringify(allowedWorkspaceIds),
      scope,
      p.codeChallenge,
      p.redirectUri,
      check.resource,
      expiresAt,
    )
    .run();

  return c.redirect(buildClientRedirect(c, p.redirectUri, { code: rawCode, state: p.state }));
}

async function renderConsentPage(
  c: Ctx,
  user: { id: string; email: string },
  client: ClientRow,
  p: AuthorizeParams,
  errorMessage: string | null,
) {
  const workspaces = await c.env.DB.prepare(
    `SELECT w.id, w.name, wm.role
     FROM workspace_members wm
     JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.user_id = ?
     ORDER BY w.name ASC`,
  )
    .bind(user.id)
    .all<{ id: string; name: string; role: string }>();
  const list = workspaces.results ?? [];
  const preCheck = list.length === 1;

  const csrf = (await consentCsrfToken(c)) ?? "";
  const redirect = new URL(p.redirectUri);
  const loopback = isLoopbackRedirect(p.redirectUri);
  const redirectHost = loopback ? `${redirect.hostname} (an app on this computer)` : redirect.host;
  const requestedScope = parseScopeParam(p.scope);
  const defaultScope: McpScope = requestedScope === "read" ? "read" : "draft";

  const rowsHtml = list
    .map(
      (w) => `
      <label class="ws">
        <input type="checkbox" name="workspace_ids" value="${escapeHtml(w.id)}"${preCheck ? " checked" : ""} />
        <span class="ws-name">${escapeHtml(w.name)}</span>
        <span class="ws-role">Role: ${escapeHtml(w.role)}</span>
      </label>`,
    )
    .join("");

  const hidden = (name: string, value: string) =>
    `<input type="hidden" name="${name}" value="${escapeHtml(value)}" />`;

  c.header("Cache-Control", "no-store");
  // No form-action directive: Chrome applies it to the post-submit redirect back to the client.
  c.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  return c.html(
    pageShell(
      "Authorize access",
      `
    <h1>Allow ${escapeHtml(client.client_name)} to use Ads Talk?</h1>
    <p class="muted">Signed in as <strong>${escapeHtml(user.email)}</strong>.</p>
    <div class="box">
      <div><span class="muted">Application name (self-reported):</span> <strong>${escapeHtml(client.client_name)}</strong></div>
      <div><span class="muted">After you approve, you return to:</span> <strong>${escapeHtml(redirectHost)}</strong></div>
    </div>
    ${
      loopback
        ? `<p class="warn">This application receives the approval on your own computer. Only continue if you just started this connection from an app you trust, such as Claude Code.</p>`
        : `<p class="muted">Only continue if you started this connection yourself and recognize ${escapeHtml(redirect.hostname)}.</p>`
    }
    ${errorMessage ? `<p class="error" role="alert">${escapeHtml(errorMessage)}</p>` : ""}
    <form method="POST" action="/oauth/authorize">
      ${hidden("csrf_token", csrf)}
      ${hidden("client_id", p.clientId)}
      ${hidden("redirect_uri", p.redirectUri)}
      ${hidden("state", p.state)}
      ${hidden("response_type", p.responseType)}
      ${hidden("code_challenge", p.codeChallenge)}
      ${hidden("code_challenge_method", p.codeChallengeMethod)}
      ${hidden("resource", p.resource)}
      ${hidden("scope", p.scope)}
      <fieldset>
        <legend>Workspaces this application may access</legend>
        ${rowsHtml || "<p>No workspaces found. Create a workspace in Ads Talk first.</p>"}
      </fieldset>
      <fieldset>
        <legend>Permission</legend>
        <label class="radio"><input type="radio" name="grant_scope" value="read"${defaultScope === "read" ? " checked" : ""} /> Read analytics and dashboards only</label>
        <label class="radio"><input type="radio" name="grant_scope" value="draft"${defaultScope === "draft" ? " checked" : ""} /> Read analytics and draft campaign plans. Launching still needs your approval in Ads Talk.</label>
      </fieldset>
      <div class="actions">
        <button type="submit" name="decision" value="deny" class="secondary">Cancel</button>
        <button type="submit" name="decision" value="allow" class="primary">Allow access</button>
      </div>
    </form>`,
    ),
  );
}

function renderErrorPage(c: Ctx, message: string, status: 400 | 401 | 403 = 400) {
  c.header("Cache-Control", "no-store");
  return c.html(
    pageShell(
      "Authorization error",
      `<h1>Cannot authorize this application</h1><p class="error" role="alert">${escapeHtml(message)}</p>
       <p class="muted">You can close this window and try connecting again from your AI assistant.</p>`,
    ),
    status,
  );
}

function pageShell(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)} - Ads Talk</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;background:#F8F5F0;color:#1C1917;margin:0;padding:32px 16px}
    main{max-width:520px;margin:0 auto;background:#FFFDF9;border:1px solid #E5DFD5;border-radius:10px;padding:28px}
    h1{margin:0 0 8px;font-size:22px;line-height:1.3}
    .muted{color:#57534E;line-height:1.5}
    .box{border:1px solid #D6CFC4;border-radius:8px;padding:12px;margin:12px 0;line-height:1.7;word-break:break-word}
    .warn{background:#FEF3C7;border:1px solid #D97706;border-radius:8px;padding:10px;line-height:1.5}
    .error{background:#FEE2E2;border:1px solid #B91C1C;border-radius:8px;padding:10px;color:#7F1D1D}
    fieldset{border:0;padding:0;margin:0 0 18px}
    legend{font-weight:600;margin-bottom:10px}
    .ws{display:flex;align-items:center;gap:10px;padding:12px;border:1px solid #D6CFC4;border-radius:8px;margin-bottom:8px;cursor:pointer;min-height:44px;box-sizing:border-box}
    .ws input,.radio input{width:18px;height:18px}
    .ws-name{font-weight:600}
    .ws-role{margin-left:auto;font-size:12px;color:#57534E}
    .radio{display:flex;gap:8px;align-items:flex-start;margin-bottom:8px;cursor:pointer;line-height:1.4;min-height:44px}
    .actions{display:flex;gap:12px}
    button{flex:1;min-height:44px;padding:12px 16px;border-radius:6px;font-weight:600;font-size:15px;cursor:pointer}
    .primary{background:#C2410C;color:#FFFFFF;border:0}
    .secondary{background:#FFFFFF;color:#1C1917;border:1px solid #A8A29E}
  </style>
</head>
<body><main>${body}</main></body>
</html>`;
}

// ---------------------------------------------------------------------------
// Token endpoint, refresh rotation and revocation
// ---------------------------------------------------------------------------

async function readTokenParams(c: Ctx): Promise<Record<string, string>> {
  const contentType = c.req.header("content-type") || "";
  const params: Record<string, string> = {};
  try {
    if (contentType.includes("application/json")) {
      const body = (await c.req.json()) as Record<string, unknown>;
      for (const [k, v] of Object.entries(body ?? {})) if (typeof v === "string") params[k] = v;
    } else {
      const form = await c.req.formData();
      for (const [k, v] of form.entries()) if (typeof v === "string") params[k] = v;
    }
  } catch {
    // Empty or malformed body: handled as missing parameters below.
  }
  return params;
}

function oauthError(c: Ctx, status: 400 | 401, error: string, description?: string) {
  c.header("Cache-Control", "no-store");
  c.header("Pragma", "no-cache");
  if (status === 401) c.header("WWW-Authenticate", 'Basic realm="ads-talk-oauth"');
  return c.json({ error, ...(description ? { error_description: description } : {}) }, status);
}

type ClientAuth = { ok: true; client: ClientRow } | { ok: false; status: 400 | 401; error: string; description: string };

async function authenticateClient(c: Ctx, params: Record<string, string>): Promise<ClientAuth> {
  const basic = parseBasicAuth(c.req.header("authorization"));
  if (basic && params.client_id && params.client_id !== basic.clientId) {
    return { ok: false, status: 400, error: "invalid_request", description: "client_id does not match credentials" };
  }
  const clientId = basic?.clientId ?? params.client_id ?? "";
  if (!clientId) return { ok: false, status: 401, error: "invalid_client", description: "client_id is required" };
  const client = await loadClient(c.env.DB, clientId);
  if (!client) return { ok: false, status: 401, error: "invalid_client", description: "Unknown client" };

  const method = client.token_endpoint_auth_method ?? "none";
  if (method !== "none") {
    const secret = basic?.clientSecret ?? params.client_secret ?? "";
    if (!secret || !client.client_secret_hash) {
      return { ok: false, status: 401, error: "invalid_client", description: "Client authentication required" };
    }
    const ok = await timingSafeEqual(await sha256Hex(secret), client.client_secret_hash);
    if (!ok) return { ok: false, status: 401, error: "invalid_client", description: "Client authentication failed" };
  }
  return { ok: true, client };
}

interface GrantSeed {
  grantId: string;
  userId: string;
  clientId: string;
  clientName: string;
  allowedWorkspaceIds: string[];
  scope: McpScope;
  resource: string | null;
}

async function issueTokenPair(db: D1Database, g: GrantSeed, nowMs: number) {
  const accessToken = `adstalk_mcp_${randomToken(32)}`;
  const refreshToken = `adstalk_rt_${randomToken(32)}`;
  const accessExpires = new Date(nowMs + ACCESS_TOKEN_TTL_SEC * 1000).toISOString();
  const refreshExpires = new Date(nowMs + REFRESH_TOKEN_TTL_SEC * 1000).toISOString();
  const allowed = JSON.stringify(g.allowedWorkspaceIds);
  const insert = `INSERT INTO mcp_oauth_tokens (
      id, token_hash, client_id, client_name, user_id, allowed_workspace_ids_json, scope, expires_at, grant_id, kind, resource
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  const statements = [
    db
      .prepare(insert)
      .bind(createId("mcptok"), await sha256Hex(accessToken), g.clientId, g.clientName, g.userId, allowed, g.scope, accessExpires, g.grantId, "access", g.resource),
    db
      .prepare(insert)
      .bind(createId("mcprt"), await sha256Hex(refreshToken), g.clientId, g.clientName, g.userId, allowed, g.scope, refreshExpires, g.grantId, "refresh", g.resource),
  ];
  return { accessToken, refreshToken, refreshExpires, statements };
}

function tokenResponse(c: Ctx, accessToken: string, refreshToken: string, scope: McpScope) {
  c.header("Cache-Control", "no-store");
  c.header("Pragma", "no-cache");
  return c.json({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SEC,
    refresh_token: refreshToken,
    scope,
  });
}

export async function revokeGrant(db: D1Database, grantId: string, reason: string): Promise<void> {
  const now = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        `UPDATE mcp_oauth_grants SET revoked_at = COALESCE(revoked_at, ?), revoked_reason = COALESCE(revoked_reason, ?) WHERE id = ?`,
      )
      .bind(now, reason, grantId),
    db.prepare(`UPDATE mcp_oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE grant_id = ?`).bind(now, grantId),
  ]);
}

export async function handleOAuthToken(c: Ctx) {
  const params = await readTokenParams(c);
  const auth = await authenticateClient(c, params);
  if (!auth.ok) return oauthError(c, auth.status, auth.error, auth.description);

  if (params.grant_type === "authorization_code") return exchangeAuthorizationCode(c, auth.client, params);
  if (params.grant_type === "refresh_token") return exchangeRefreshToken(c, auth.client, params);
  return oauthError(c, 400, "unsupported_grant_type", "Use authorization_code or refresh_token");
}

async function exchangeAuthorizationCode(c: Ctx, client: ClientRow, params: Record<string, string>) {
  const db = c.env.DB;
  if (!params.code) return oauthError(c, 400, "invalid_request", "code is required");
  if (!params.redirect_uri) return oauthError(c, 400, "invalid_request", "redirect_uri is required");
  if (!params.code_verifier) return oauthError(c, 400, "invalid_request", "code_verifier is required");

  const codeHash = await sha256Hex(params.code);
  const row = await db
    .prepare(`SELECT * FROM mcp_oauth_codes WHERE code_hash = ?`)
    .bind(codeHash)
    .first<{
      client_id: string;
      user_id: string;
      allowed_workspace_ids_json: string;
      scope: McpScope;
      code_challenge: string | null;
      code_challenge_method: string | null;
      redirect_uri: string;
      resource: string | null;
      expires_at: string;
      used_at: string | null;
      grant_id: string | null;
    }>();
  if (!row) return oauthError(c, 400, "invalid_grant", "Invalid authorization code");

  if (row.used_at) {
    // RFC 6749 4.1.2: a reused code SHOULD revoke the tokens it already produced.
    if (row.grant_id) await revokeGrant(db, row.grant_id, "authorization_code_reuse");
    return oauthError(c, 400, "invalid_grant", "Authorization code already used");
  }

  // Burn the code on the first redemption attempt, whatever its outcome, so it cannot be retried.
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const burn = await db
    .prepare(`UPDATE mcp_oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL`)
    .bind(now, codeHash)
    .run();
  if ((burn.meta?.changes ?? 0) !== 1) return oauthError(c, 400, "invalid_grant", "Authorization code already used");

  if (row.expires_at <= now) return oauthError(c, 400, "invalid_grant", "Authorization code expired");
  if (row.client_id !== client.client_id) return oauthError(c, 400, "invalid_grant", "Code was issued to another client");
  if (row.redirect_uri !== params.redirect_uri) {
    return oauthError(c, 400, "invalid_grant", "redirect_uri does not match the authorization request");
  }
  if (row.code_challenge_method !== "S256" || !(await verifyPkceS256(params.code_verifier, row.code_challenge))) {
    return oauthError(c, 400, "invalid_grant", "PKCE verification failed");
  }
  const resource = normalizeResource(params.resource, getBaseUrl(c));
  if (resource === null || (resource && row.resource && resource !== row.resource)) {
    return oauthError(c, 400, "invalid_target", "resource does not match the authorization request");
  }

  const grantId = createId("mcpgr");
  const seed: GrantSeed = {
    grantId,
    userId: row.user_id,
    clientId: client.client_id,
    clientName: client.client_name,
    allowedWorkspaceIds: JSON.parse(row.allowed_workspace_ids_json || "[]") as string[],
    scope: row.scope,
    resource: row.resource ?? resource ?? `${getBaseUrl(c)}/mcp`,
  };
  const pair = await issueTokenPair(db, seed, nowMs);
  await db.batch([
    db
      .prepare(
        `INSERT INTO mcp_oauth_grants (id, user_id, client_id, client_name, allowed_workspace_ids_json, scope, resource, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(grantId, seed.userId, seed.clientId, seed.clientName, JSON.stringify(seed.allowedWorkspaceIds), seed.scope, seed.resource, pair.refreshExpires),
    ...pair.statements,
    db.prepare(`UPDATE mcp_oauth_codes SET grant_id = ? WHERE code_hash = ?`).bind(grantId, codeHash),
  ]);
  return tokenResponse(c, pair.accessToken, pair.refreshToken, seed.scope);
}

// Window in which re-presenting a just-rotated refresh token counts as a network retry.
export const REFRESH_REUSE_GRACE_MS = 60_000;

async function exchangeRefreshToken(c: Ctx, client: ClientRow, params: Record<string, string>) {
  const db = c.env.DB;
  if (!params.refresh_token) return oauthError(c, 400, "invalid_request", "refresh_token is required");
  const tokenHash = await sha256Hex(params.refresh_token);
  const row = await db
    .prepare(
      `SELECT t.id, t.grant_id, t.client_id, t.expires_at, t.revoked_at, t.rotated_at, t.allowed_workspace_ids_json,
              g.user_id, g.scope, g.resource, g.client_name, g.revoked_at AS grant_revoked_at
       FROM mcp_oauth_tokens t
       JOIN mcp_oauth_grants g ON g.id = t.grant_id
       WHERE t.token_hash = ? AND t.kind = 'refresh'`,
    )
    .bind(tokenHash)
    .first<{
      id: string;
      grant_id: string;
      client_id: string;
      expires_at: string;
      revoked_at: string | null;
      rotated_at: string | null;
      allowed_workspace_ids_json: string;
      user_id: string;
      scope: McpScope;
      resource: string | null;
      client_name: string;
      grant_revoked_at: string | null;
    }>();
  if (!row) return oauthError(c, 400, "invalid_grant", "Invalid refresh token");
  if (row.client_id !== client.client_id) return oauthError(c, 400, "invalid_grant", "Refresh token was issued to another client");

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  // A client that lost the response to its last refresh may retry with the same token.
  // Inside a short grace window that is a retry, not theft: issue a fresh pair and
  // retire every other live refresh token in the family so only the newest one works.
  const inGrace =
    Boolean(row.rotated_at) &&
    !row.grant_revoked_at &&
    nowMs - Date.parse(row.rotated_at!) < REFRESH_REUSE_GRACE_MS;
  if (row.rotated_at && !inGrace) {
    // A rotated refresh token came back: assume theft and kill the whole family.
    await revokeGrant(db, row.grant_id, "refresh_token_reuse");
    return oauthError(c, 400, "invalid_grant", "Refresh token already used");
  }
  if ((row.revoked_at && !inGrace) || row.grant_revoked_at) {
    return oauthError(c, 400, "invalid_grant", "Refresh token revoked");
  }
  if (row.expires_at <= now) return oauthError(c, 400, "invalid_grant", "Refresh token expired");

  const requested = parseScopeParam(params.scope);
  if (requested === "draft" && row.scope !== "draft") {
    return oauthError(c, 400, "invalid_scope", "Requested scope exceeds the original grant");
  }
  const resource = normalizeResource(params.resource, getBaseUrl(c));
  if (resource === null || (resource && row.resource && resource !== row.resource)) {
    return oauthError(c, 400, "invalid_target", "resource does not match the grant");
  }

  if (inGrace) {
    await db
      .prepare(
        `UPDATE mcp_oauth_tokens SET rotated_at = ?, revoked_at = ?
         WHERE grant_id = ? AND kind = 'refresh' AND rotated_at IS NULL`,
      )
      .bind(now, now, row.grant_id)
      .run();
  } else {
    const rotate = await db
      .prepare(
        `UPDATE mcp_oauth_tokens SET rotated_at = ?, revoked_at = ? WHERE id = ? AND rotated_at IS NULL AND revoked_at IS NULL`,
      )
      .bind(now, now, row.id)
      .run();
    if ((rotate.meta?.changes ?? 0) !== 1) {
      await revokeGrant(db, row.grant_id, "refresh_token_reuse");
      return oauthError(c, 400, "invalid_grant", "Refresh token already used");
    }
  }

  // Re-check live membership so a removed member's grant shrinks on the next refresh.
  const members = await db
    .prepare(`SELECT workspace_id FROM workspace_members WHERE user_id = ?`)
    .bind(row.user_id)
    .all<{ workspace_id: string }>();
  const live = new Set((members.results ?? []).map((m) => m.workspace_id));
  const allowed = (JSON.parse(row.allowed_workspace_ids_json || "[]") as string[]).filter((id) => live.has(id));

  const seed: GrantSeed = {
    grantId: row.grant_id,
    userId: row.user_id,
    clientId: client.client_id,
    clientName: row.client_name,
    allowedWorkspaceIds: allowed,
    scope: row.scope,
    resource: row.resource,
  };
  const pair = await issueTokenPair(db, seed, nowMs);
  await db.batch([
    ...pair.statements,
    db
      .prepare(
        `UPDATE mcp_oauth_grants SET allowed_workspace_ids_json = ?, expires_at = ?, last_used_at = ? WHERE id = ?`,
      )
      .bind(JSON.stringify(allowed), pair.refreshExpires, now, row.grant_id),
  ]);
  return tokenResponse(c, pair.accessToken, pair.refreshToken, row.scope);
}

// RFC 7009 token revocation. Always 200 for unknown tokens so the endpoint is not an oracle.
export async function handleOAuthRevoke(c: Ctx) {
  const params = await readTokenParams(c);
  const auth = await authenticateClient(c, params);
  if (!auth.ok) return oauthError(c, auth.status, auth.error, auth.description);
  if (!params.token) return oauthError(c, 400, "invalid_request", "token is required");

  const row = await c.env.DB.prepare(
    `SELECT id, grant_id, client_id, kind FROM mcp_oauth_tokens WHERE token_hash = ?`,
  )
    .bind(await sha256Hex(params.token))
    .first<{ id: string; grant_id: string | null; client_id: string; kind: string }>();

  if (row && row.client_id === auth.client.client_id) {
    if (row.kind === "refresh" && row.grant_id) {
      await revokeGrant(c.env.DB, row.grant_id, "revoked_by_client");
    } else {
      await c.env.DB.prepare(`UPDATE mcp_oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?`)
        .bind(new Date().toISOString(), row.id)
        .run();
    }
  }
  c.header("Cache-Control", "no-store");
  return c.body(null, 200);
}

// ---------------------------------------------------------------------------
// Bearer verification for /mcp
// ---------------------------------------------------------------------------

export interface VerifiedMcpToken {
  tokenId: string;
  grantId: string | null;
  userId: string;
  userEmail: string;
  clientName: string;
  allowedWorkspaceIds: string[];
  scope: McpScope;
}

export async function verifyMcpBearer(
  db: D1Database,
  authHeader: string | undefined,
  expectedResource: string,
): Promise<VerifiedMcpToken | null> {
  if (!authHeader || !/^bearer /i.test(authHeader)) return null;
  const raw = authHeader.slice(7).trim();
  if (!raw || raw.length > 512) return null;
  const now = new Date().toISOString();

  const row = await db
    .prepare(
      `SELECT t.id, t.grant_id, t.user_id, u.email, t.client_name, t.allowed_workspace_ids_json, t.scope, t.resource
       FROM mcp_oauth_tokens t
       JOIN users u ON u.id = t.user_id
       LEFT JOIN mcp_oauth_grants g ON g.id = t.grant_id
       WHERE t.token_hash = ? AND t.kind = 'access' AND t.revoked_at IS NULL AND t.expires_at > ?
         AND (g.id IS NULL OR g.revoked_at IS NULL)`,
    )
    .bind(await sha256Hex(raw), now)
    .first<{
      id: string;
      grant_id: string | null;
      user_id: string;
      email: string;
      client_name: string;
      allowed_workspace_ids_json: string;
      scope: McpScope;
      resource: string | null;
    }>();
  if (!row) return null;
  // Audience check (RFC 8707). Legacy tokens issued before resource binding have no resource.
  if (row.resource && row.resource !== expectedResource) return null;

  if (row.grant_id) {
    const staleBefore = new Date(Date.now() - 60_000).toISOString();
    await db
      .prepare(
        `UPDATE mcp_oauth_grants SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)`,
      )
      .bind(now, row.grant_id, staleBefore)
      .run();
  }

  return {
    tokenId: row.id,
    grantId: row.grant_id,
    userId: row.user_id,
    userEmail: row.email,
    clientName: row.client_name,
    allowedWorkspaceIds: JSON.parse(row.allowed_workspace_ids_json || "[]") as string[],
    scope: row.scope,
  };
}

// ---------------------------------------------------------------------------
// Per-user connection list for Settings (/api/mcp/tokens)
// ---------------------------------------------------------------------------

export async function listUserMcpGrants(db: D1Database, userId: string) {
  const rows = await db
    .prepare(
      `SELECT id, client_name, allowed_workspace_ids_json, scope, last_used_at, expires_at, created_at
       FROM mcp_oauth_grants
       WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
       ORDER BY created_at DESC`,
    )
    .bind(userId, new Date().toISOString())
    .all<{
      id: string;
      client_name: string;
      allowed_workspace_ids_json: string;
      scope: string;
      last_used_at: string | null;
      expires_at: string;
      created_at: string;
    }>();
  return (rows.results ?? []).map((t) => ({
    ...t,
    allowedWorkspaceIds: JSON.parse(t.allowed_workspace_ids_json || "[]") as string[],
  }));
}

export async function revokeUserMcpGrant(db: D1Database, userId: string, grantId: string): Promise<boolean> {
  const owned = await db
    .prepare(`SELECT id FROM mcp_oauth_grants WHERE id = ? AND user_id = ?`)
    .bind(grantId, userId)
    .first<{ id: string }>();
  if (!owned) return false;
  await revokeGrant(db, grantId, "revoked_by_user");
  return true;
}
