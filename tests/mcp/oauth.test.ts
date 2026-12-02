import { describe, expect, it, vi } from "vitest";
import { REFRESH_REUSE_GRACE_MS } from "../../src/worker/mcp/oauth.ts";
import { listUserMcpGrants, revokeUserMcpGrant } from "../../src/worker/mcp-server.ts";
import { matchRedirectUri, normalizeResource, validateRegistrationRedirectUri } from "../../src/worker/mcp/oauth-core.ts";
import {
  approveConsent,
  authorizeQuery,
  BASE,
  CLAUDE_REDIRECT,
  connect,
  pkcePair,
  registerClient,
  rpc,
  setup,
  tokenRequest,
} from "./harness.ts";

async function authorizeParams(clientId: string, overrides: Record<string, string> = {}) {
  const { verifier, challenge } = await pkcePair();
  return {
    verifier,
    params: {
      response_type: "code",
      client_id: clientId,
      redirect_uri: CLAUDE_REDIRECT,
      state: "xyz",
      code_challenge: challenge,
      code_challenge_method: "S256",
      ...overrides,
    } as Record<string, string>,
  };
}

async function issueCode(h: Awaited<ReturnType<typeof setup>>, clientId: string) {
  const { verifier, params } = await authorizeParams(clientId);
  const res = await approveConsent(h, params);
  expect(res.status).toBe(302);
  const loc = new URL(res.headers.get("location")!);
  return { verifier, code: loc.searchParams.get("code")!, loc };
}

describe("redirect URI rules (pure)", () => {
  it("accepts https and loopback http, rejects everything else", () => {
    expect(validateRegistrationRedirectUri(CLAUDE_REDIRECT).ok).toBe(true);
    expect(validateRegistrationRedirectUri("http://localhost:3118/callback").ok).toBe(true);
    expect(validateRegistrationRedirectUri("http://127.0.0.1/callback").ok).toBe(true);
    expect(validateRegistrationRedirectUri("http://evil.example/cb").ok).toBe(false);
    expect(validateRegistrationRedirectUri("https://a.example/cb#frag").ok).toBe(false);
    expect(validateRegistrationRedirectUri("javascript:alert(1)").ok).toBe(false);
    expect(validateRegistrationRedirectUri("https://user:pw@a.example/cb").ok).toBe(false);
  });

  it("matches exactly, and ignores only the port for loopback", () => {
    expect(matchRedirectUri(CLAUDE_REDIRECT, [CLAUDE_REDIRECT])).toBe(true);
    expect(matchRedirectUri(`${CLAUDE_REDIRECT}/x`, [CLAUDE_REDIRECT])).toBe(false);
    expect(matchRedirectUri("https://claude.ai/api/mcp/auth_callback?x=1", [CLAUDE_REDIRECT])).toBe(false);
    expect(matchRedirectUri("http://localhost:49152/callback", ["http://localhost/callback"])).toBe(true);
    expect(matchRedirectUri("http://localhost:49152/other", ["http://localhost/callback"])).toBe(false);
    expect(matchRedirectUri("http://127.0.0.1:5000/callback", ["http://localhost/callback"])).toBe(false);
  });

  it("normalizes the RFC 8707 resource", () => {
    expect(normalizeResource(`${BASE}/mcp`, BASE)).toBe(`${BASE}/mcp`);
    expect(normalizeResource(`${BASE}/mcp/`, BASE)).toBe(`${BASE}/mcp`);
    expect(normalizeResource(BASE, BASE)).toBe(`${BASE}/mcp`);
    expect(normalizeResource("https://other.example/mcp", BASE)).toBeNull();
    expect(normalizeResource(undefined, BASE)).toBeUndefined();
  });
});

describe("dynamic client registration", () => {
  it("registers a public client with validated redirect URIs", async () => {
    const h = await setup();
    const { res, json } = await registerClient(h, {
      client_name: "Claude",
      redirect_uris: [CLAUDE_REDIRECT, "http://localhost/callback"],
    });
    expect(res.status).toBe(201);
    expect(json.token_endpoint_auth_method).toBe("none");
    expect(json.client_secret).toBeUndefined();
    expect(json.grant_types).toEqual(["authorization_code", "refresh_token"]);
  });

  it.each([
    [{ client_name: "x" }, "invalid_redirect_uri"],
    [{ redirect_uris: [] }, "invalid_redirect_uri"],
    [{ redirect_uris: ["http://evil.example/cb"] }, "invalid_redirect_uri"],
    [{ redirect_uris: ["https://a.example/cb#x"] }, "invalid_redirect_uri"],
    [{ redirect_uris: Array.from({ length: 11 }, (_, i) => `https://a.example/${i}`) }, "invalid_redirect_uri"],
    [{ redirect_uris: [`https://a.example/${"x".repeat(2100)}`] }, "invalid_redirect_uri"],
    [{ redirect_uris: [CLAUDE_REDIRECT], token_endpoint_auth_method: "private_key_jwt" }, "invalid_client_metadata"],
    [{ redirect_uris: [CLAUDE_REDIRECT], grant_types: ["client_credentials"] }, "invalid_client_metadata"],
  ])("rejects %j", async (body, error) => {
    const h = await setup();
    const { res, json } = await registerClient(h, body);
    expect(res.status).toBe(400);
    expect(json.error).toBe(error);
  });

  it("rejects a non-JSON body", async () => {
    const h = await setup();
    const res = await h.request("/oauth/register", { method: "POST", body: "nope", headers: { "content-type": "application/json" } });
    expect(res.status).toBe(400);
  });
});

describe("authorization endpoint", () => {
  it("shows an error page (no redirect) for an unknown client", async () => {
    const h = await setup();
    const { params } = await authorizeParams("mcpcli_unknown");
    const res = await h.request(authorizeQuery(params), { headers: { cookie: h.cookie } });
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
  });

  it("shows an error page (no redirect) for a mismatched redirect_uri on GET and POST", async () => {
    const h = await setup();
    const { json } = await registerClient(h);
    const { params } = await authorizeParams(String(json.client_id), { redirect_uri: "https://evil.example/cb" });
    const get = await h.request(authorizeQuery(params), { headers: { cookie: h.cookie } });
    expect(get.status).toBe(400);
    expect(get.headers.get("location")).toBeNull();

    // Even with a valid CSRF token taken from a legitimate consent page, the POST re-validates.
    const good = await authorizeParams(String(json.client_id));
    const page = await h.request(authorizeQuery(good.params), { headers: { cookie: h.cookie } });
    const csrf = (await page.text()).match(/name="csrf_token" value="([^"]+)"/)![1]!;
    const post = await approveConsent(h, params, { csrf });
    expect(post.status).toBe(400);
    expect(post.headers.get("location")).toBeNull();
  });

  it("requires S256 PKCE and reports it to the registered redirect", async () => {
    const h = await setup();
    const { json } = await registerClient(h);
    const { params } = await authorizeParams(String(json.client_id));
    delete params.code_challenge;
    const res = await h.request(authorizeQuery(params), { headers: { cookie: h.cookie } });
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!);
    expect(`${loc.origin}${loc.pathname}`).toBe(CLAUDE_REDIRECT);
    expect(loc.searchParams.get("error")).toBe("invalid_request");
    expect(loc.searchParams.get("iss")).toBe(BASE);

    const plain = await authorizeParams(String(json.client_id), { code_challenge_method: "plain" });
    const res2 = await h.request(authorizeQuery(plain.params), { headers: { cookie: h.cookie } });
    expect(new URL(res2.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
  });

  it("accepts a loopback redirect on any port", async () => {
    const h = await setup();
    const { json } = await registerClient(h, { client_name: "Claude Code", redirect_uris: ["http://localhost/callback"] });
    const { params } = await authorizeParams(String(json.client_id), { redirect_uri: "http://localhost:51234/callback" });
    const res = await h.request(authorizeQuery(params), { headers: { cookie: h.cookie } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("an app on this computer");
  });

  it("consent shows the client name and redirect host, and pre-checks only a single workspace", async () => {
    const h = await setup();
    const { json } = await registerClient(h, { client_name: "Claude <script>", redirect_uris: [CLAUDE_REDIRECT] });
    const { params } = await authorizeParams(String(json.client_id));
    const html = await (await h.request(authorizeQuery(params), { headers: { cookie: h.cookie } })).text();
    expect(html).toContain("Claude &lt;script&gt;");
    expect(html).toContain("claude.ai");
    expect(html).not.toContain(String(json.client_id) + "</");
    expect(html).not.toMatch(/name="workspace_ids" value="[^"]+" checked/);

    const single = await setup([{ id: "ws_only", name: "Only" }]);
    const { json: c2 } = await registerClient(single);
    const p2 = await authorizeParams(String(c2.client_id));
    const html2 = await (await single.request(authorizeQuery(p2.params), { headers: { cookie: single.cookie } })).text();
    expect(html2).toMatch(/name="workspace_ids" value="ws_only" checked/);
  });

  it("rejects a consent POST without the session-bound CSRF token or from another origin", async () => {
    const h = await setup();
    const { json } = await registerClient(h);
    const { params } = await authorizeParams(String(json.client_id));
    const noToken = await approveConsent(h, params, { csrf: null });
    expect(noToken.status).toBe(403);
    const wrongToken = await approveConsent(h, params, { csrf: "forged" });
    expect(wrongToken.status).toBe(403);
    const crossSite = await approveConsent(h, params, { origin: "https://evil.example" });
    expect(crossSite.status).toBe(403);
  });

  it("deny returns access_denied to the client", async () => {
    const h = await setup();
    const { json } = await registerClient(h);
    const { params } = await authorizeParams(String(json.client_id));
    const page = await h.request(authorizeQuery(params), { headers: { cookie: h.cookie } });
    const csrf = (await page.text()).match(/name="csrf_token" value="([^"]+)"/)![1]!;
    const form = new URLSearchParams({ ...params, csrf_token: csrf, decision: "deny" });
    const res = await h.request("/oauth/authorize", {
      method: "POST",
      headers: { cookie: h.cookie, "content-type": "application/x-www-form-urlencoded", origin: BASE },
      body: form.toString(),
    });
    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
  });
});

describe("token endpoint: authorization_code", () => {
  it("issues a short-lived access token and a refresh token", async () => {
    const h = await setup();
    const { tokenJson } = await connect(h);
    expect(tokenJson.token_type).toBe("Bearer");
    expect(tokenJson.expires_in).toBe(3600);
    expect(String(tokenJson.refresh_token)).toMatch(/^adstalk_rt_/);
    // Hashed at rest: the raw refresh token never appears in the database.
    const rows = h.raw.prepare(`SELECT token_hash FROM mcp_oauth_tokens`).all();
    expect(JSON.stringify(rows)).not.toContain(String(tokenJson.refresh_token));
  });

  it("rejects a mismatched redirect_uri", async () => {
    const h = await setup();
    const { json } = await registerClient(h, { client_name: "C", redirect_uris: [CLAUDE_REDIRECT, "https://claude.com/api/mcp/auth_callback"] });
    const clientId = String(json.client_id);
    const { verifier, code } = await issueCode(h, clientId);
    const { res, json: out } = await tokenRequest(h, {
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: "https://claude.com/api/mcp/auth_callback",
      code_verifier: verifier,
    });
    expect(res.status).toBe(400);
    expect(out.error).toBe("invalid_grant");
  });

  it("rejects a code presented by another client", async () => {
    const h = await setup();
    const { json: a } = await registerClient(h);
    const { json: b } = await registerClient(h);
    const { verifier, code } = await issueCode(h, String(a.client_id));
    const { json } = await tokenRequest(h, {
      grant_type: "authorization_code",
      code,
      client_id: String(b.client_id),
      redirect_uri: CLAUDE_REDIRECT,
      code_verifier: verifier,
    });
    expect(json.error).toBe("invalid_grant");
  });

  it("rejects a missing PKCE verifier", async () => {
    const h = await setup();
    const { json: c } = await registerClient(h);
    const { code } = await issueCode(h, String(c.client_id));
    const { res, json } = await tokenRequest(h, {
      grant_type: "authorization_code",
      code,
      client_id: String(c.client_id),
      redirect_uri: CLAUDE_REDIRECT,
    });
    expect(res.status).toBe(400);
    expect(json.error).toBe("invalid_request");
  });

  it("rejects a wrong PKCE verifier and burns the code", async () => {
    const h = await setup();
    const { json: c } = await registerClient(h);
    const clientId = String(c.client_id);
    const { verifier, code } = await issueCode(h, clientId);
    const wrong = await pkcePair();
    const first = await tokenRequest(h, {
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: CLAUDE_REDIRECT,
      code_verifier: wrong.verifier,
    });
    expect(first.json.error).toBe("invalid_grant");
    const retry = await tokenRequest(h, {
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: CLAUDE_REDIRECT,
      code_verifier: verifier,
    });
    expect(retry.json.error).toBe("invalid_grant");
  });

  it("rejects code reuse and revokes the tokens it produced", async () => {
    const h = await setup();
    const { clientId, code, verifier, accessToken } = await connect(h);
    const ok = await rpc(h, accessToken, { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(ok.status).toBe(200);
    const { json } = await tokenRequest(h, {
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: CLAUDE_REDIRECT,
      code_verifier: verifier,
    });
    expect(json.error).toBe("invalid_grant");
    const after = await rpc(h, accessToken, { jsonrpc: "2.0", id: 2, method: "ping" });
    expect(after.status).toBe(401);
  });

  it("rejects an unknown client and a resource for another server", async () => {
    const h = await setup();
    const unknown = await tokenRequest(h, { grant_type: "authorization_code", code: "x", client_id: "nope" });
    expect(unknown.res.status).toBe(401);
    expect(unknown.json.error).toBe("invalid_client");

    const { json: c } = await registerClient(h);
    const { verifier, code } = await issueCode(h, String(c.client_id));
    const { json } = await tokenRequest(h, {
      grant_type: "authorization_code",
      code,
      client_id: String(c.client_id),
      redirect_uri: CLAUDE_REDIRECT,
      code_verifier: verifier,
      resource: "https://other.example/mcp",
    });
    expect(json.error).toBe("invalid_target");
  });

  it("requires the client secret for a confidential DCR client", async () => {
    const h = await setup();
    const { json: c } = await registerClient(h, {
      client_name: "Conf",
      redirect_uris: [CLAUDE_REDIRECT],
      token_endpoint_auth_method: "client_secret_basic",
    });
    expect(String(c.client_secret)).toMatch(/^adstalk_cs_/);
    const clientId = String(c.client_id);
    const { verifier, code } = await issueCode(h, clientId);
    const noSecret = await tokenRequest(h, {
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: CLAUDE_REDIRECT,
      code_verifier: verifier,
    });
    expect(noSecret.res.status).toBe(401);

    const second = await issueCode(h, clientId);
    const basic = `Basic ${btoa(`${clientId}:${String(c.client_secret)}`)}`;
    const ok = await tokenRequest(
      h,
      { grant_type: "authorization_code", code: second.code, redirect_uri: CLAUDE_REDIRECT, code_verifier: second.verifier },
      { authorization: basic },
    );
    expect(ok.res.status).toBe(200);
    expect(ok.json.access_token).toBeTruthy();
  });
});

describe("token endpoint: refresh_token rotation", () => {
  it("rotates refresh tokens and revokes the family on reuse", async () => {
    const h = await setup();
    const { clientId, refreshToken: rt1 } = await connect(h);

    const r2 = await tokenRequest(h, { grant_type: "refresh_token", refresh_token: rt1, client_id: clientId });
    expect(r2.res.status).toBe(200);
    const rt2 = String(r2.json.refresh_token);
    const at2 = String(r2.json.access_token);
    expect(rt2).not.toBe(rt1);
    expect((await rpc(h, at2, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(200);

    const r3 = await tokenRequest(h, { grant_type: "refresh_token", refresh_token: rt2, client_id: clientId });
    expect(r3.res.status).toBe(200);
    const rt3 = String(r3.json.refresh_token);
    const at3 = String(r3.json.access_token);

    // Replaying an already-rotated token after the retry grace window signals theft:
    // everything in the family dies.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + REFRESH_REUSE_GRACE_MS + 1000);
    const replay = await tokenRequest(h, { grant_type: "refresh_token", refresh_token: rt1, client_id: clientId });
    vi.useRealTimers();
    expect(replay.res.status).toBe(400);
    expect(replay.json.error).toBe("invalid_grant");

    const latest = await tokenRequest(h, { grant_type: "refresh_token", refresh_token: rt3, client_id: clientId });
    expect(latest.json.error).toBe("invalid_grant");
    expect((await rpc(h, at3, { jsonrpc: "2.0", id: 2, method: "ping" })).status).toBe(401);
  });

  it("treats an immediate retry of a just-rotated refresh token as a network retry", async () => {
    const h = await setup();
    const { clientId, refreshToken: rt1 } = await connect(h);
    const first = await tokenRequest(h, { grant_type: "refresh_token", refresh_token: rt1, client_id: clientId });
    expect(first.res.status).toBe(200);
    const lostRt = String(first.json.refresh_token);

    // The client never saw `first` and retries with rt1.
    const retry = await tokenRequest(h, { grant_type: "refresh_token", refresh_token: rt1, client_id: clientId });
    expect(retry.res.status).toBe(200);
    const rtRetry = String(retry.json.refresh_token);
    expect((await rpc(h, String(retry.json.access_token), { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(200);

    // The retry pair keeps working after the grace window; the grant was not revoked.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + REFRESH_REUSE_GRACE_MS + 1000);
    const next = await tokenRequest(h, { grant_type: "refresh_token", refresh_token: rtRetry, client_id: clientId });
    vi.useRealTimers();
    expect(next.res.status).toBe(200);
    void lostRt;
  });

  it("rejects a refresh token presented by another client", async () => {
    const h = await setup();
    const { refreshToken } = await connect(h);
    const { json: other } = await registerClient(h);
    const { json } = await tokenRequest(h, {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: String(other.client_id),
    });
    expect(json.error).toBe("invalid_grant");
  });

  it("does not let a read grant refresh into draft scope", async () => {
    const h = await setup();
    const { clientId, refreshToken } = await connect(h, { scope: "read" });
    const { json } = await tokenRequest(h, {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      scope: "draft",
    });
    expect(json.error).toBe("invalid_scope");
  });

  it("drops workspaces the user no longer belongs to on refresh", async () => {
    const h = await setup();
    const { clientId, refreshToken } = await connect(h, { workspaceIds: ["ws_a", "ws_b"] });
    h.raw.prepare(`DELETE FROM workspace_members WHERE workspace_id = 'ws_b'`).run();
    await tokenRequest(h, { grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId });
    const grants = await listUserMcpGrants(h.d1, "usr_1");
    expect(grants[0]!.allowedWorkspaceIds).toEqual(["ws_a"]);
  });
});

describe("revocation and per-user connection list", () => {
  it("RFC 7009: revoking the refresh token kills the grant", async () => {
    const h = await setup();
    const { clientId, accessToken, refreshToken } = await connect(h);
    const res = await h.request("/oauth/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken, token_type_hint: "refresh_token", client_id: clientId }).toString(),
    });
    expect(res.status).toBe(200);
    expect((await rpc(h, accessToken, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    const unknown = await h.request("/oauth/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: "does-not-exist", client_id: clientId }).toString(),
    });
    expect(unknown.status).toBe(200);
  });

  it("lists one entry per connection and revokes it", async () => {
    const h = await setup();
    const { clientId, accessToken, refreshToken } = await connect(h);
    await tokenRequest(h, { grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId });
    const list = await listUserMcpGrants(h.d1, "usr_1");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ client_name: "Claude", scope: "draft", allowedWorkspaceIds: ["ws_a"] });
    expect(await revokeUserMcpGrant(h.d1, "someone_else", list[0]!.id)).toBe(false);
    expect(await revokeUserMcpGrant(h.d1, "usr_1", list[0]!.id)).toBe(true);
    expect(await listUserMcpGrants(h.d1, "usr_1")).toHaveLength(0);
    expect((await rpc(h, accessToken, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  });
});

describe("discovery metadata", () => {
  it("advertises refresh, revocation, PKCE and the path-suffixed resource document", async () => {
    const h = await setup();
    const as = (await (await h.request("/.well-known/oauth-authorization-server")).json()) as Record<string, unknown>;
    expect(as.issuer).toBe(BASE);
    expect(as.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect(as.revocation_endpoint).toBe(`${BASE}/oauth/revoke`);
    expect(as.token_endpoint_auth_methods_supported).toContain("none");

    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const prm = (await (await h.request(path)).json()) as Record<string, unknown>;
      expect(prm.resource).toBe(`${BASE}/mcp`);
      expect(prm.authorization_servers).toEqual([BASE]);
    }
  });
});
