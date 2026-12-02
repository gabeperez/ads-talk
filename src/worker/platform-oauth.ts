import type { Context } from "hono";
import { z } from "zod";
import { hasLiveSync } from "../connectors/adapters/index.ts";
import {
  GOOGLE_ADS_BASE,
  googleAdsHeaders,
  googleAdsSearchStream,
  normalizeCustomerId,
} from "../connectors/adapters/google-ads.ts";
import { LINKEDIN_REST_BASE, linkedinGetAll, linkedinHeaders } from "../connectors/adapters/linkedin-ads.ts";
import { META_GRAPH_BASE, META_GRAPH_VERSION, metaGetAll } from "../connectors/adapters/meta-graph.ts";
import { tiktokGet } from "../connectors/adapters/tiktok-ads.ts";
import { saveConnection } from "../connectors/connections.ts";
import { fetchJson } from "../connectors/http.ts";
import { createId, randomToken, sha256Hex } from "../core/crypto.ts";
import type { ChannelId, EnvBindings } from "../core/types.ts";
import { AccessDeniedError, NotFoundError, WorkspaceDB } from "../core/workspace-db.ts";
import { getVault, openWorkspaceForUser } from "./auth.ts";
import { getBaseUrl } from "./mcp-server.ts";
import { isoDaysAgo, startConnectionSync } from "./sync-dispatch.ts";

// X is intentionally absent: the X Ads API needs OAuth 1.0a plus separate Ads API
// approval, so X data comes in through CSV or the Windsor bridge for now.
export type OAuthProviderId = "meta" | "google" | "tiktok" | "linkedin";
const PROVIDERS: OAuthProviderId[] = ["meta", "google", "tiktok", "linkedin"];

// Channels whose connection may also hold write credentials (campaign launches).
const WRITE_CAPABLE: Partial<Record<string, string>> = { meta_ads: "ads_management" };

export interface DiscoveredAccount {
  channel: ChannelId;
  accountId: string;
  accountName: string;
  subtitle?: string;
  pageAccessToken?: string;
  // Merged into the connection metadata on confirm (currency, loginCustomerId, ...).
  metadata?: Record<string, unknown>;
}

interface StoredTokenPayload {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  scope?: string;
  grantedScopes?: string[];
  platformUserId?: string;
}

export interface OAuthProviderInfo {
  id: OAuthProviderId;
  label: string;
  channels: ChannelId[];
  channelSummary: string;
  configured: boolean;
  callbackUrl: string;
}

async function pkceChallengeS256(verifier: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const bytes = new Uint8Array(hash);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function getOAuthProvidersStatus(env: EnvBindings, baseUrl: string): OAuthProviderInfo[] {
  return [
    {
      id: "meta",
      label: "Meta",
      channels: ["meta_ads", "instagram_organic", "facebook_organic"],
      channelSummary: "Meta Ads, Instagram Organic, Facebook Pages",
      configured: Boolean(env.META_APP_ID && env.META_APP_SECRET),
      callbackUrl: `${baseUrl}/api/oauth/meta/callback`,
    },
    {
      id: "google",
      label: "Google",
      channels: ["ga4", "google_ads", "youtube_organic"],
      channelSummary: "Google Analytics 4, Google Ads, YouTube",
      configured: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
      callbackUrl: `${baseUrl}/api/oauth/google/callback`,
    },
    {
      id: "tiktok",
      label: "TikTok",
      channels: ["tiktok_ads"],
      channelSummary: "TikTok Ads Manager",
      configured: Boolean(env.TIKTOK_APP_ID && env.TIKTOK_APP_SECRET),
      callbackUrl: `${baseUrl}/api/oauth/tiktok/callback`,
    },
    {
      id: "linkedin",
      label: "LinkedIn",
      channels: ["linkedin_ads", "linkedin_organic"],
      channelSummary: "LinkedIn Campaign Manager & Pages",
      configured: Boolean(env.LINKEDIN_CLIENT_ID && env.LINKEDIN_CLIENT_SECRET),
      callbackUrl: `${baseUrl}/api/oauth/linkedin/callback`,
    },
  ];
}

export async function handlePlatformOAuthStart(c: Context<{ Bindings: EnvBindings }>) {
  const wsId = c.req.param("wsId") ?? "";
  const provider = c.req.param("provider") as OAuthProviderId;
  if (!PROVIDERS.includes(provider)) {
    return c.json({ error: `Unsupported OAuth provider: ${provider}` }, 400);
  }

  const { user, wdb } = await openWorkspaceForUser(c, wsId);
  wdb.requireRole("admin");

  const baseUrl = getBaseUrl(c);
  const callbackUrl = `${baseUrl}/api/oauth/${provider}/callback`;
  const rawState = randomToken(32);
  const stateHash = await sha256Hex(rawState);
  const codeVerifier: string | null = null;
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO platform_oauth_states (id, state_hash, workspace_id, user_id, provider, code_verifier, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(createId("ost"), stateHash, wdb.workspaceId, user.id, provider, codeVerifier, expiresAt)
    .run();

  let authorizeUrl = "";

  if (provider === "meta") {
    if (!c.env.META_APP_ID || !c.env.META_APP_SECRET) {
      return c.json({ error: "Meta OAuth is not configured on this server (missing META_APP_ID / META_APP_SECRET)" }, 400);
    }
    const url = new URL(`https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth`);
    url.searchParams.set("client_id", c.env.META_APP_ID);
    url.searchParams.set("redirect_uri", callbackUrl);
    url.searchParams.set("state", rawState);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", metaOAuthScopes(c.env).join(","));
    authorizeUrl = url.toString();
  } else if (provider === "google") {
    if (!c.env.GOOGLE_CLIENT_ID || !c.env.GOOGLE_CLIENT_SECRET) {
      return c.json({ error: "Google OAuth is not configured on this server (missing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)" }, 400);
    }
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", c.env.GOOGLE_CLIENT_ID);
    url.searchParams.set("redirect_uri", callbackUrl);
    url.searchParams.set("state", rawState);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("include_granted_scopes", "true");
    const scopes = [
      "https://www.googleapis.com/auth/analytics.readonly",
      "https://www.googleapis.com/auth/yt-analytics.readonly",
      "https://www.googleapis.com/auth/youtube.readonly",
    ];
    // Google retired developer tokens on 2026-09-09; Ads access needs only this scope plus
    // API access approved for the Cloud project.
    scopes.push("https://www.googleapis.com/auth/adwords");
    url.searchParams.set("scope", scopes.join(" "));
    authorizeUrl = url.toString();
  } else if (provider === "tiktok") {
    if (!c.env.TIKTOK_APP_ID || !c.env.TIKTOK_APP_SECRET) {
      return c.json({ error: "TikTok OAuth is not configured on this server (missing TIKTOK_APP_ID / TIKTOK_APP_SECRET)" }, 400);
    }
    const url = new URL("https://business-api.tiktok.com/portal/auth");
    url.searchParams.set("app_id", c.env.TIKTOK_APP_ID);
    url.searchParams.set("state", rawState);
    url.searchParams.set("redirect_uri", callbackUrl);
    authorizeUrl = url.toString();
  } else if (provider === "linkedin") {
    if (!c.env.LINKEDIN_CLIENT_ID || !c.env.LINKEDIN_CLIENT_SECRET) {
      return c.json({ error: "LinkedIn OAuth is not configured on this server (missing LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET)" }, 400);
    }
    const url = new URL("https://www.linkedin.com/oauth/v2/authorization");
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", c.env.LINKEDIN_CLIENT_ID);
    url.searchParams.set("redirect_uri", callbackUrl);
    url.searchParams.set("state", rawState);
    url.searchParams.set("scope", "r_ads r_ads_reporting rw_ads");
    authorizeUrl = url.toString();
  }

  return c.json({ authorizeUrl });
}

async function discoverMetaAccounts(accessToken: string): Promise<DiscoveredAccount[]> {
  const discovered: DiscoveredAccount[] = [];

  // 1. Ad accounts (paginated; agencies often manage more than one page of accounts).
  try {
    type AdAccount = { id: string; name?: string; currency?: string; business?: { name?: string } };
    const { rows } = await metaGetAll<AdAccount>(
      `${META_GRAPH_BASE}/me/adaccounts?fields=id,account_id,name,currency,account_status,business{name}&limit=100`,
      accessToken,
      10,
    ).catch(() =>
      // business needs business_management; fall back to the plain list without it.
      metaGetAll<AdAccount>(
        `${META_GRAPH_BASE}/me/adaccounts?fields=id,account_id,name,currency,account_status&limit=100`,
        accessToken,
        10,
      ),
    );
    for (const acc of rows) {
      discovered.push({
        channel: "meta_ads",
        accountId: acc.id,
        accountName: acc.name || acc.id,
        subtitle: `Meta Ads · ${acc.currency || "USD"}${acc.business?.name ? ` · ${acc.business.name}` : ""}`,
        metadata: acc.business?.name ? { parentName: acc.business.name } : undefined,
      });
    }
  } catch {
    // Non-fatal: the user may have granted Pages access only.
  }

  // 2. Facebook Pages and their linked Instagram professional accounts.
  try {
    const { rows } = await metaGetAll<{
      id: string;
      name?: string;
      access_token?: string;
      instagram_business_account?: { id: string; username?: string; name?: string };
      business?: { name?: string };
    }>(
      `${META_GRAPH_BASE}/me/accounts?fields=id,name,access_token,business{name},instagram_business_account{id,username,name}&limit=100`,
      accessToken,
      10,
    ).catch(() =>
      // The instagram_business_account field errors when the Instagram permissions were
      // not granted; Pages alone still work.
      metaGetAll<{
        id: string;
        name?: string;
        access_token?: string;
        instagram_business_account?: { id: string; username?: string; name?: string };
        business?: { name?: string };
      }>(`${META_GRAPH_BASE}/me/accounts?fields=id,name,access_token&limit=100`, accessToken, 10),
    );
    for (const page of rows) {
      discovered.push({
        channel: "facebook_organic",
        accountId: page.id,
        accountName: page.name || `Page ${page.id}`,
        subtitle: "Facebook Page",
        pageAccessToken: page.access_token,
        metadata: page.business?.name ? { parentName: page.business.name } : undefined,
      });
      if (page.instagram_business_account?.id) {
        const ig = page.instagram_business_account;
        discovered.push({
          channel: "instagram_organic",
          accountId: ig.id,
          accountName: ig.username ? `@${ig.username}` : ig.name || `IG ${ig.id}`,
          subtitle: `Instagram (${page.name || "linked page"})`,
          pageAccessToken: page.access_token,
          metadata: page.business?.name ? { parentName: page.business.name } : undefined,
        });
      }
    }
  } catch {
    // Non-fatal
  }

  return discovered;
}

// Base scopes work for any app with the Marketing API use case. The others need extra use
// cases on the Meta app (Instagram, Page ads); asking for a scope the app has not added makes
// the whole login fail with "Invalid Scopes", so they are opt-in via META_OPTIONAL_SCOPES.
const META_BASE_SCOPES = ["ads_read", "ads_management", "business_management", "pages_show_list", "pages_read_engagement"];
const META_OPTIONAL_SCOPES = new Set(["instagram_basic", "instagram_manage_insights", "pages_manage_ads"]);

export function metaOAuthScopes(env: { META_OPTIONAL_SCOPES?: string }): string[] {
  const extra = (env.META_OPTIONAL_SCOPES || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => META_OPTIONAL_SCOPES.has(s));
  return [...new Set([...META_BASE_SCOPES, ...extra])];
}

async function metaIdentity(accessToken: string): Promise<{ userId?: string; grantedScopes: string[] }> {
  const headers = { Authorization: `Bearer ${accessToken}` };
  const out: { userId?: string; grantedScopes: string[] } = { grantedScopes: [] };
  try {
    const me = (await (await fetch(`${META_GRAPH_BASE}/me?fields=id`, { headers })).json()) as { id?: string };
    out.userId = me.id;
    const perms = (await (await fetch(`${META_GRAPH_BASE}/me/permissions`, { headers })).json()) as {
      data?: Array<{ permission: string; status: string }>;
    };
    out.grantedScopes = (perms.data ?? []).filter((p) => p.status === "granted").map((p) => p.permission);
  } catch {
    // Identity is best-effort; missing scopes just means no write access is stored.
  }
  return out;
}

const MAX_GOOGLE_ADS_ROOTS = 25;

export async function discoverGoogleAdsAccounts(
  accessToken: string,
  devToken?: string,
): Promise<DiscoveredAccount[]> {
  const list = await fetchJson<{ resourceNames?: string[] }>(
    "Google Ads",
    `${GOOGLE_ADS_BASE}/customers:listAccessibleCustomers`,
    { headers: googleAdsHeaders(accessToken, devToken) },
  );
  const roots = (list.resourceNames ?? []).map(normalizeCustomerId).slice(0, MAX_GOOGLE_ADS_ROOTS);
  const byId = new Map<string, DiscoveredAccount>();

  for (const cid of roots) {
    let info: { descriptiveName?: string; currencyCode?: string; manager?: boolean; testAccount?: boolean } | undefined;
    try {
      const { rows } = await googleAdsSearchStream<{ customer?: typeof info }>(
        cid,
        "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.manager, customer.test_account FROM customer",
        googleAdsHeaders(accessToken, devToken),
      );
      info = rows[0]?.customer;
    } catch {
      continue; // Cancelled or otherwise unreadable account.
    }
    if (!info) continue;

    if (!info.manager) {
      byId.set(cid, {
        channel: "google_ads",
        accountId: cid,
        accountName: info.descriptiveName || `Google Ads ${cid}`,
        subtitle: `Google Ads · ${info.currencyCode || "unknown currency"}${info.testAccount ? " · test account" : ""}`,
        metadata: { currency: info.currencyCode ?? null, loginCustomerId: null },
      });
      continue;
    }

    try {
      const { rows } = await googleAdsSearchStream<{
        customerClient?: {
          id?: string;
          descriptiveName?: string;
          currencyCode?: string;
          manager?: boolean;
          testAccount?: boolean;
        };
      }>(
        cid,
        `SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code,
  customer_client.manager, customer_client.test_account, customer_client.status
FROM customer_client
WHERE customer_client.manager = FALSE AND customer_client.status = 'ENABLED'`,
        googleAdsHeaders(accessToken, devToken, cid),
      );
      for (const row of rows) {
        const client = row.customerClient;
        const id = client?.id ? String(client.id) : "";
        // Direct access wins over a manager route; direct roots also overwrite later.
        if (!id || byId.has(id)) continue;
        byId.set(id, {
          channel: "google_ads",
          accountId: id,
          accountName: client?.descriptiveName || `Google Ads ${id}`,
          subtitle: `Google Ads · ${client?.currencyCode || "unknown currency"} · via ${info.descriptiveName || `manager ${cid}`}`,
          metadata: {
            currency: client?.currencyCode ?? null,
            loginCustomerId: cid,
            ...(info.descriptiveName ? { parentName: info.descriptiveName } : {}),
          },
        });
      }
    } catch {
      // Non-fatal: skip managers whose hierarchy cannot be read.
    }
  }
  return [...byId.values()];
}

async function discoverGoogleAccounts(
  accessToken: string,
  googleAdsDevToken?: string,
): Promise<DiscoveredAccount[]> {
  const discovered: DiscoveredAccount[] = [];
  const headers = { Authorization: `Bearer ${accessToken}` };

  // 1. Google Analytics 4 Properties
  try {
    const gaRes = await fetch("https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=100", {
      headers,
    });
    if (gaRes.ok) {
      const json = (await gaRes.json()) as {
        accountSummaries?: Array<{
          displayName?: string;
          propertySummaries?: Array<{ property: string; displayName?: string }>;
        }>;
      };
      for (const acct of json.accountSummaries ?? []) {
        for (const prop of acct.propertySummaries ?? []) {
          const propId = prop.property.replace(/^properties\//, "");
          discovered.push({
            channel: "ga4",
            accountId: propId,
            accountName: prop.displayName || `GA4 ${propId}`,
            subtitle: `GA4 Property · ${acct.displayName || "Google Analytics"}`,
            metadata: acct.displayName ? { parentName: acct.displayName } : undefined,
          });
        }
      }
    }
  } catch {
    // Non-fatal
  }

  // 2. YouTube Channels
  try {
    const ytRes = await fetch(
      "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true&maxResults=25",
      { headers },
    );
    if (ytRes.ok) {
      const json = (await ytRes.json()) as {
        items?: Array<{ id: string; snippet?: { title?: string; customUrl?: string } }>;
      };
      for (const ch of json.items ?? []) {
        discovered.push({
          channel: "youtube_organic",
          accountId: ch.id,
          accountName: ch.snippet?.title || ch.id,
          subtitle: `YouTube Channel ${ch.snippet?.customUrl || ""}`.trim(),
        });
      }
    }
  } catch {
    // Non-fatal
  }

  // 3. Google Ads: directly accessible customers, plus every client account under each
  // accessible manager (MCC). Client accounts are queried through the manager, so the
  // manager id is kept as loginCustomerId for the sync.
  try {
    discovered.push(...(await discoverGoogleAdsAccounts(accessToken, googleAdsDevToken)));
  } catch {
    // Non-fatal: the token may not carry the adwords scope.
  }

  return discovered;
}

// Names and currencies for the advertisers the TikTok token was granted. advertiser/info
// takes a JSON array of ids; batches stay small because the documented max is unstated.
export async function discoverTikTokAdvertisers(accessToken: string, advertiserIds: string[]): Promise<DiscoveredAccount[]> {
  const info = new Map<string, { name?: string; currency?: string; timezone?: string; status?: string }>();
  for (let i = 0; i < advertiserIds.length; i += 50) {
    try {
      const data = await tiktokGet<{
        list?: Array<{ advertiser_id: string | number; name?: string; currency?: string; timezone?: string; status?: string }>;
      }>(
        "advertiser/info/",
        {
          advertiser_ids: advertiserIds.slice(i, i + 50),
          fields: ["advertiser_id", "name", "currency", "timezone", "status"],
        },
        accessToken,
      );
      for (const a of data.list ?? []) info.set(String(a.advertiser_id), a);
    } catch {
      // Non-fatal: fall back to bare advertiser ids.
    }
  }
  return advertiserIds.map((advId) => {
    const a = info.get(advId);
    return {
      channel: "tiktok_ads" as const,
      accountId: advId,
      accountName: a?.name || `TikTok Advertiser ${advId}`,
      subtitle: `TikTok Ads · ${a?.currency || "unknown currency"}${a?.timezone ? ` · ${a.timezone}` : ""}`,
      metadata: { currency: a?.currency ?? null, timezone: a?.timezone ?? null },
    };
  });
}

export async function discoverLinkedInAdAccounts(accessToken: string): Promise<DiscoveredAccount[]> {
  try {
    const accounts = await linkedinGetAll<{
      id: number | string;
      name?: string;
      currency?: string;
      status?: string;
      test?: boolean;
    }>(`${LINKEDIN_REST_BASE}/adAccounts?q=search`, linkedinHeaders(accessToken), 1000);
    return accounts.map((el) => ({
      channel: "linkedin_ads" as const,
      accountId: String(el.id),
      accountName: el.name || `LinkedIn Account ${el.id}`,
      subtitle: `LinkedIn Ads · ${el.currency || "unknown currency"}${el.status ? ` · ${el.status}` : ""}${el.test ? " · test" : ""}`,
      metadata: { currency: el.currency ?? null },
    }));
  } catch {
    return [];
  }
}

export async function handlePlatformOAuthCallback(c: Context<{ Bindings: EnvBindings }>) {
  const provider = c.req.param("provider") as OAuthProviderId;
  const rawState = c.req.query("state");
  const code = c.req.query("code") || c.req.query("auth_code");
  const oauthError = c.req.query("error") || c.req.query("error_description");

  if (!rawState) {
    return c.redirect("/app?oauth_error=missing_state", 302);
  }

  const stateHash = await sha256Hex(rawState);
  const stateRow = await c.env.DB.prepare(
    `SELECT id, workspace_id, user_id, provider, code_verifier, expires_at
     FROM platform_oauth_states WHERE state_hash = ? AND provider = ?`,
  )
    .bind(stateHash, provider)
    .first<{
      id: string;
      workspace_id: string;
      user_id: string;
      provider: OAuthProviderId;
      code_verifier: string | null;
      expires_at: string;
    }>();

  if (!stateRow || stateRow.expires_at <= new Date().toISOString()) {
    return c.redirect("/app?oauth_error=expired_or_invalid_state", 302);
  }

  // Single-use state deletion immediately to prevent replay attacks
  await c.env.DB.prepare(`DELETE FROM platform_oauth_states WHERE id = ?`).bind(stateRow.id).run();

  const settingsBase = `/w/${stateRow.workspace_id}/settings?tab=connections`;
  if (oauthError || !code) {
    return c.redirect(`${settingsBase}&oauth_error=${encodeURIComponent(oauthError || "cancelled")}`, 302);
  }

  const baseUrl = getBaseUrl(c);
  const callbackUrl = `${baseUrl}/api/oauth/${provider}/callback`;
  let tokenPayload: StoredTokenPayload;
  let discovered: DiscoveredAccount[] = [];

  try {
    if (provider === "meta") {
      const tokenUrl = new URL(`${META_GRAPH_BASE}/oauth/access_token`);
      tokenUrl.searchParams.set("client_id", c.env.META_APP_ID || "");
      tokenUrl.searchParams.set("client_secret", c.env.META_APP_SECRET || "");
      tokenUrl.searchParams.set("redirect_uri", callbackUrl);
      tokenUrl.searchParams.set("code", code);

      const tokRes = await fetch(tokenUrl.toString());
      const tokJson = (await tokRes.json()) as {
        access_token?: string;
        expires_in?: number;
        error?: { message?: string };
      };
      if (!tokRes.ok || !tokJson.access_token) {
        throw new Error(tokJson.error?.message || "Meta token exchange failed");
      }

      // Upgrade to 60-day long-lived token
      let finalToken = tokJson.access_token;
      let expiresIn = tokJson.expires_in || 3600;
      const llUrl = new URL(`${META_GRAPH_BASE}/oauth/access_token`);
      llUrl.searchParams.set("grant_type", "fb_exchange_token");
      llUrl.searchParams.set("client_id", c.env.META_APP_ID || "");
      llUrl.searchParams.set("client_secret", c.env.META_APP_SECRET || "");
      llUrl.searchParams.set("fb_exchange_token", tokJson.access_token);
      const llRes = await fetch(llUrl.toString());
      if (llRes.ok) {
        const llJson = (await llRes.json()) as { access_token?: string; expires_in?: number };
        if (llJson.access_token) {
          finalToken = llJson.access_token;
          expiresIn = llJson.expires_in || 60 * 24 * 3600;
        }
      }

      const identity = await metaIdentity(finalToken);
      tokenPayload = {
        accessToken: finalToken,
        expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
        grantedScopes: identity.grantedScopes,
        platformUserId: identity.userId,
      };
      discovered = await discoverMetaAccounts(finalToken);
    } else if (provider === "google") {
      const form = new URLSearchParams({
        code,
        client_id: c.env.GOOGLE_CLIENT_ID || "",
        client_secret: c.env.GOOGLE_CLIENT_SECRET || "",
        redirect_uri: callbackUrl,
        grant_type: "authorization_code",
      });
      const tokRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });
      const tokJson = (await tokRes.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
        error_description?: string;
      };
      if (!tokRes.ok || !tokJson.access_token) {
        throw new Error(tokJson.error_description || "Google token exchange failed");
      }
      tokenPayload = {
        accessToken: tokJson.access_token,
        refreshToken: tokJson.refresh_token,
        expiresAt: new Date(Date.now() + (tokJson.expires_in || 3600) * 1000).toISOString(),
        scope: tokJson.scope,
        grantedScopes: (tokJson.scope || "").split(" ").filter(Boolean),
      };
      discovered = await discoverGoogleAccounts(tokJson.access_token, c.env.GOOGLE_ADS_DEVELOPER_TOKEN);
    } else if (provider === "tiktok") {
      const tokRes = await fetch("https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          app_id: c.env.TIKTOK_APP_ID,
          secret: c.env.TIKTOK_APP_SECRET,
          auth_code: code,
        }),
      });
      const tokJson = (await tokRes.json()) as {
        code?: number;
        message?: string;
        data?: { access_token?: string; advertiser_ids?: string[] };
      };
      if (!tokRes.ok || !tokJson.data?.access_token) {
        throw new Error(tokJson.message || "TikTok token exchange failed");
      }
      // Marketing API access tokens do not expire; they stay valid until revoked.
      tokenPayload = { accessToken: tokJson.data.access_token };
      discovered = await discoverTikTokAdvertisers(tokJson.data.access_token, tokJson.data.advertiser_ids ?? []);
    } else if (provider === "linkedin") {
      const form = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: callbackUrl,
        client_id: c.env.LINKEDIN_CLIENT_ID || "",
        client_secret: c.env.LINKEDIN_CLIENT_SECRET || "",
      });
      const tokRes = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });
      const tokJson = (await tokRes.json()) as {
        access_token?: string;
        expires_in?: number;
        refresh_token?: string;
        scope?: string;
        error_description?: string;
      };
      if (!tokRes.ok || !tokJson.access_token) {
        throw new Error(tokJson.error_description || "LinkedIn token exchange failed");
      }
      tokenPayload = {
        accessToken: tokJson.access_token,
        refreshToken: tokJson.refresh_token,
        expiresAt: new Date(Date.now() + (tokJson.expires_in || 5184000) * 1000).toISOString(),
        scope: tokJson.scope,
      };
      discovered = await discoverLinkedInAdAccounts(tokJson.access_token);
    } else {
      throw new Error(`Unsupported provider: ${provider}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "OAuth callback failed";
    return c.redirect(`${settingsBase}&oauth_error=${encodeURIComponent(msg)}`, 302);
  }

  // Only offer accounts we can actually sync; others would show as connected but stay empty.
  discovered = discovered.filter((d) => hasLiveSync(d.channel));

  // Encrypt pending token + page tokens under the workspace DEK
  const ws = await c.env.DB.prepare(
    `SELECT id, wrapped_dek, kek_version FROM workspaces WHERE id = ?`,
  )
    .bind(stateRow.workspace_id)
    .first<{ id: string; wrapped_dek: string; kek_version: string }>();
  if (!ws) {
    return c.redirect("/app?oauth_error=workspace_not_found", 302);
  }

  const vault = getVault(c.env, c.req.url);
  const encryptedToken = await vault.encryptForWorkspace(
    ws.id,
    ws.wrapped_dek,
    ws.kek_version,
    JSON.stringify({ tokenPayload, pageTokens: Object.fromEntries(discovered.filter((d) => d.pageAccessToken).map((d) => [`${d.channel}:${d.accountId}`, d.pageAccessToken!])) }),
    `oauth_pending:${provider}`,
  );

  // Strip raw pageAccessToken before storing public discovery list
  const safeDiscovered = discovered.map(({ pageAccessToken: _omit, ...rest }) => rest);
  const pendingId = createId("opd");
  const pendingExp = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO platform_oauth_pending (
      id, workspace_id, user_id, provider, encrypted_token_payload, discovered_accounts_json, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      pendingId,
      stateRow.workspace_id,
      stateRow.user_id,
      provider,
      encryptedToken,
      JSON.stringify(safeDiscovered),
      pendingExp,
    )
    .run();

  return c.redirect(`${settingsBase}&oauth_pick=${encodeURIComponent(pendingId)}`, 302);
}

export async function handleGetPendingOAuthSelection(c: Context<{ Bindings: EnvBindings }>) {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId") ?? "");
  wdb.requireRole("admin");

  const row = await c.env.DB.prepare(
    `SELECT id, provider, discovered_accounts_json, expires_at
     FROM platform_oauth_pending
     WHERE id = ? AND workspace_id = ? AND user_id = ? AND expires_at > ?`,
  )
    .bind(c.req.param("pendingId"), wdb.workspaceId, user.id, new Date().toISOString())
    .first<{
      id: string;
      provider: OAuthProviderId;
      discovered_accounts_json: string;
      expires_at: string;
    }>();

  if (!row) throw new NotFoundError("OAuth account selection session expired. Please reconnect.");

  return c.json({
    pendingId: row.id,
    provider: row.provider,
    accounts: JSON.parse(row.discovered_accounts_json) as DiscoveredAccount[],
    expiresAt: row.expires_at,
  });
}

export async function handleConfirmPendingOAuthSelection(c: Context<{ Bindings: EnvBindings }>) {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId") ?? "");
  wdb.requireRole("admin");

  const body = z
    .object({
      selected: z
        .array(
          z.object({
            channel: z.string(),
            accountId: z.string().min(1),
            accountName: z.string().min(1),
          }),
        )
        .min(1),
    })
    .parse(await c.req.json());

  const row = await c.env.DB.prepare(
    `SELECT id, provider, encrypted_token_payload, discovered_accounts_json, expires_at
     FROM platform_oauth_pending
     WHERE id = ? AND workspace_id = ? AND user_id = ? AND expires_at > ?`,
  )
    .bind(c.req.param("pendingId"), wdb.workspaceId, user.id, new Date().toISOString())
    .first<{
      id: string;
      provider: OAuthProviderId;
      encrypted_token_payload: string;
      discovered_accounts_json: string;
      expires_at: string;
    }>();

  if (!row) throw new AccessDeniedError("OAuth selection expired. Please sign in again.");

  // Only accounts the platform actually returned for this token can be connected.
  const offeredList = JSON.parse(row.discovered_accounts_json) as DiscoveredAccount[];
  const offered = new Set(offeredList.map((a) => `${a.channel}:${a.accountId}`));
  const discoveredMeta = new Map(offeredList.map((a) => [`${a.channel}:${a.accountId}`, a.metadata ?? {}]));
  const notOffered = body.selected.filter((s) => !offered.has(`${s.channel}:${s.accountId}`));
  if (notOffered.length > 0) {
    throw new AccessDeniedError("Selection includes accounts that were not returned by the platform.");
  }

  const ws = await wdb.getWorkspace();
  const vault = getVault(c.env, c.req.url);
  const decrypted = JSON.parse(
    await vault.decryptForWorkspace(
      ws.id,
      ws.wrapped_dek,
      ws.kek_version,
      row.encrypted_token_payload,
      `oauth_pending:${row.provider}`,
    ),
  ) as {
    tokenPayload: StoredTokenPayload;
    pageTokens?: Record<string, string>;
  };

  const createdIds: string[] = [];

  for (const item of body.selected) {
    const channel = item.channel as ChannelId;
    const specificToken = decrypted.pageTokens?.[`${channel}:${item.accountId}`];
    const credObj = specificToken
      ? { ...decrypted.tokenPayload, accessToken: specificToken }
      : decrypted.tokenPayload;

    const encryptedRead = await vault.encryptForWorkspace(
      ws.id,
      ws.wrapped_dek,
      ws.kek_version,
      JSON.stringify(credObj),
      `conn:${channel}:read`,
    );

    // Store write access only when the platform actually granted the management scope.
    const writeScope = WRITE_CAPABLE[channel];
    const canWrite = Boolean(writeScope && decrypted.tokenPayload.grantedScopes?.includes(writeScope));
    const encryptedWrite = canWrite
      ? await vault.encryptForWorkspace(
          ws.id,
          ws.wrapped_dek,
          ws.kek_version,
          JSON.stringify(credObj),
          `conn:${channel}:write`,
        )
      : null;

    const connId = await saveConnection(wdb, {
      channel,
      authMode: "oauth",
      accountId: item.accountId,
      accountName: item.accountName,
      encryptedRead,
      encryptedWrite,
      metadata: {
        ...discoveredMeta.get(`${channel}:${item.accountId}`),
        provider: row.provider,
        oauthConnected: true,
        hasWriteToken: canWrite,
        platformUserId: decrypted.tokenPayload.platformUserId ?? null,
        connectedByUserId: user.id,
      },
    });
    createdIds.push(connId);

    await wdb.logAudit({
      action: "connection.oauth_added",
      resourceType: "connection",
      resourceId: connId,
      summary: `Connected ${channel} (${item.accountName}) via 1-click ${row.provider} OAuth`,
      payload: { channel, accountId: item.accountId, provider: row.provider },
    });
  }

  // Delete pending selection immediately after confirmation
  await c.env.DB.prepare(`DELETE FROM platform_oauth_pending WHERE id = ?`).bind(row.id).run();

  // Kick off a 365-day backfill for each new connection so dashboards fill right away.
  for (const connectionId of createdIds) {
    await startConnectionSync({
      env: c.env,
      workspaceId: wdb.workspaceId,
      connectionId,
      trigger: "backfill",
      startDate: isoDaysAgo(364),
      endDate: new Date().toISOString().slice(0, 10),
      waitUntil: (p) => c.executionCtx.waitUntil(p),
    });
  }

  return c.json({ ok: true, connectedCount: createdIds.length, connectionIds: createdIds }, 201);
}
