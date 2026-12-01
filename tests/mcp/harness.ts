import { Hono } from "hono";
import { randomToken, sha256Base64Url, sha256Hex } from "../../src/core/crypto.ts";
import type { EnvBindings } from "../../src/core/types.ts";
import { csrfOriginCheck, SESSION_COOKIE } from "../../src/worker/auth.ts";
import {
  handleAuthorizationServerMetadata,
  handleMcpMethodNotAllowed,
  handleMcpRpc,
  handleOAuthAuthorizeGet,
  handleOAuthAuthorizePost,
  handleOAuthRegister,
  handleOAuthRevoke,
  handleOAuthToken,
  handleProtectedResourceMetadata,
} from "../../src/worker/mcp-server.ts";
import { createFakeD1, seedUserWithWorkspaces } from "./d1-fake.ts";

export const BASE = "https://ads.test";
export const CLAUDE_REDIRECT = "https://claude.ai/api/mcp/auth_callback";

// Mirrors the /mcp, /oauth and /.well-known route lines in src/worker/index.ts.
export function buildApp() {
  const app = new Hono<{ Bindings: EnvBindings }>();
  app.use("*", csrfOriginCheck);
  app.get("/.well-known/oauth-protected-resource", handleProtectedResourceMetadata);
  app.get("/.well-known/oauth-protected-resource/mcp", handleProtectedResourceMetadata);
  app.get("/.well-known/oauth-authorization-server", handleAuthorizationServerMetadata);
  app.post("/oauth/register", handleOAuthRegister);
  app.get("/oauth/authorize", handleOAuthAuthorizeGet);
  app.post("/oauth/authorize", handleOAuthAuthorizePost);
  app.post("/oauth/token", handleOAuthToken);
  app.post("/oauth/revoke", handleOAuthRevoke);
  app.post("/mcp", handleMcpRpc);
  app.get("/mcp", handleMcpMethodNotAllowed);
  app.delete("/mcp", handleMcpMethodNotAllowed);
  return app;
}

export async function setup(workspaces: Array<{ id: string; name: string; role?: string }> = [
  { id: "ws_a", name: "Alpha" },
  { id: "ws_b", name: "Beta" },
]) {
  const { d1, raw } = await createFakeD1();
  seedUserWithWorkspaces(raw, "usr_1", workspaces);
  const sessionRaw = randomToken(24);
  raw
    .prepare(`INSERT INTO sessions (id, token_hash, user_id, expires_at) VALUES ('ses_1', ?, 'usr_1', ?)`)
    .run(await sha256Hex(sessionRaw), new Date(Date.now() + 3600_000).toISOString());
  const env = { DB: d1, APP_BASE_URL: BASE } as unknown as EnvBindings;
  const app = buildApp();
  const cookie = `${SESSION_COOKIE}=${encodeURIComponent(sessionRaw)}`;
  const request = (path: string, init: RequestInit = {}) => app.request(`${BASE}${path}`, init, env);
  return { app, env, raw, d1, cookie, request };
}

export type Harness = Awaited<ReturnType<typeof setup>>;

export async function registerClient(
  h: Harness,
  body: Record<string, unknown> = { client_name: "Claude", redirect_uris: [CLAUDE_REDIRECT] },
) {
  const res = await h.request("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { res, json: (await res.json()) as Record<string, unknown> };
}

export async function pkcePair() {
  const verifier = randomToken(48);
  return { verifier, challenge: await sha256Base64Url(verifier) };
}

export function authorizeQuery(params: Record<string, string>) {
  return `/oauth/authorize?${new URLSearchParams(params).toString()}`;
}

export function extractCsrf(html: string): string {
  const m = html.match(/name="csrf_token" value="([^"]+)"/);
  if (!m) throw new Error("csrf_token not found in consent page");
  return m[1]!;
}

export async function approveConsent(
  h: Harness,
  params: Record<string, string>,
  opts: { workspaceIds?: string[]; scope?: "read" | "draft"; csrf?: string | null; origin?: string } = {},
) {
  let csrf = opts.csrf;
  if (csrf === undefined) {
    const page = await h.request(authorizeQuery(params), { headers: { cookie: h.cookie } });
    csrf = extractCsrf(await page.text());
  }
  const form = new URLSearchParams(params);
  if (csrf) form.set("csrf_token", csrf);
  form.set("decision", "allow");
  form.set("grant_scope", opts.scope ?? "draft");
  for (const id of opts.workspaceIds ?? ["ws_a"]) form.append("workspace_ids", id);
  return h.request("/oauth/authorize", {
    method: "POST",
    headers: {
      cookie: h.cookie,
      "content-type": "application/x-www-form-urlencoded",
      origin: opts.origin ?? BASE,
    },
    body: form.toString(),
  });
}

export async function tokenRequest(h: Harness, params: Record<string, string>, headers: Record<string, string> = {}) {
  const res = await h.request("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(params).toString(),
  });
  return { res, json: (await res.json()) as Record<string, string | number> };
}

// Full happy path: register, consent, exchange. Returns tokens plus what was used.
export async function connect(
  h: Harness,
  opts: { workspaceIds?: string[]; scope?: "read" | "draft" } = {},
) {
  const { json: client } = await registerClient(h);
  const clientId = String(client.client_id);
  const { verifier, challenge } = await pkcePair();
  const params = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: CLAUDE_REDIRECT,
    state: "st123",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${BASE}/mcp`,
  };
  const res = await approveConsent(h, params, opts);
  const location = new URL(res.headers.get("location")!);
  const code = location.searchParams.get("code")!;
  const { json } = await tokenRequest(h, {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: CLAUDE_REDIRECT,
    code_verifier: verifier,
    resource: `${BASE}/mcp`,
  });
  return {
    clientId,
    code,
    verifier,
    accessToken: String(json.access_token),
    refreshToken: String(json.refresh_token),
    tokenJson: json,
  };
}

export async function rpc(h: Harness, accessToken: string, body: unknown, headers: Record<string, string> = {}) {
  return h.request("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
