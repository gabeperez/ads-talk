import type { Context } from "hono";
import { z } from "zod";
import { syncWorkspaceConnections } from "../connectors/platform-sync.ts";
import { createId, randomToken, sha256Hex } from "../core/crypto.ts";
import type { ChannelId, EnvBindings } from "../core/types.ts";
import { AccessDeniedError, NotFoundError, WorkspaceDB } from "../core/workspace-db.ts";
import { getVault, openWorkspaceForUser } from "./auth.ts";
import { getBaseUrl } from "./mcp-server.ts";

export type OAuthProviderId = "meta" | "google" | "tiktok" | "linkedin" | "x";

export interface DiscoveredAccount {
  channel: ChannelId;
  accountId: string;
  accountName: string;
  subtitle?: string;
  pageAccessToken?: string;
}

interface StoredTokenPayload {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  scope?: string;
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
    {
      id: "x",
      label: "X",
      channels: ["x_ads"],
      channelSummary: "X Ads & Account Analytics",
      configured: Boolean(env.X_CLIENT_ID && env.X_CLIENT_SECRET),
      callbackUrl: `${baseUrl}/api/oauth/x/callback`,
    },
  ];
}

export async function handlePlatformOAuthStart(c: Context<{ Bindings: EnvBindings }>) {
  const wsId = c.req.param("wsId") || "";
  const provider = c.req.param("provider") as OAuthProviderId;
  if (!["meta", "google", "tiktok", "linkedin", "x"].includes(provider)) {
    return c.json({ error: `Unsupported OAuth provider: ${provider}` }, 400);
  }

  const { user, wdb } = await openWorkspaceForUser(c, wsId);
  wdb.requireRole("admin");

  const baseUrl = getBaseUrl(c);
  const callbackUrl = `${baseUrl}/api/oauth/${provider}/callback`;
  const rawState = randomToken(32);
  const stateHash = await sha256Hex(rawState);
  const codeVerifier = provider === "x" ? randomToken(48) : null;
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
    const url = new URL("https://www.facebook.com/v22.0/dialog/oauth");
    url.searchParams.set("client_id", c.env.META_APP_ID);
    url.searchParams.set("redirect_uri", callbackUrl);
    url.searchParams.set("state", rawState);
    url.searchParams.set("response_type", "code");
    url.searchParams.set(
      "scope",
      "ads_read,ads_management,business_management,pages_show_list,pages_read_engagement",
    );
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
    if (c.env.GOOGLE_ADS_DEVELOPER_TOKEN) {
      scopes.push("https://www.googleapis.com/auth/adwords");
    }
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
  } else if (provider === "x") {
    if (!c.env.X_CLIENT_ID || !c.env.X_CLIENT_SECRET) {
      return c.json({ error: "X OAuth is not configured on this server (missing X_CLIENT_ID / X_CLIENT_SECRET)" }, 400);
    }
    const challenge = await pkceChallengeS256(codeVerifier!);
    const url = new URL("https://twitter.com/i/oauth2/authorize");
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", c.env.X_CLIENT_ID);
    url.searchParams.set("redirect_uri", callbackUrl);
    url.searchParams.set("state", rawState);
    url.searchParams.set("scope", "tweet.read users.read offline.access");
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    authorizeUrl = url.toString();
  }

  return c.json({ authorizeUrl });
}

async function discoverMetaAccounts(accessToken: string): Promise<DiscoveredAccount[]> {
  const discovered: DiscoveredAccount[] = [];
  const auth = encodeURIComponent(accessToken);

  // 1. Meta Ad Accounts
  try {
    const adRes = await fetch(
      `https://graph.facebook.com/v22.0/me/adaccounts?fields=id,account_id,name,currency,account_status&limit=50&access_token=${auth}`,
    );
    if (adRes.ok) {
      const json = (await adRes.json()) as {
        data?: Array<{ id: string; name?: string; currency?: string; account_status?: number }>;
      };
      for (const acc of json.data ?? []) {
        discovered.push({
          channel: "meta_ads",
          accountId: acc.id,
          accountName: acc.name || acc.id,
          subtitle: `Meta Ads · ${acc.currency || "USD"}`,
        });
      }
    }
  } catch {
    // Non-fatal: continue discovering pages/IG
  }

  // 2. Facebook Pages & linked Instagram Business Accounts
  try {
    let pageRes = await fetch(
      `https://graph.facebook.com/v22.0/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}&limit=50&access_token=${auth}`,
    );
    if (!pageRes.ok) {
      pageRes = await fetch(
        `https://graph.facebook.com/v22.0/me/accounts?fields=id,name,access_token&limit=50&access_token=${auth}`,
      );
    }
    if (pageRes.ok) {
      const json = (await pageRes.json()) as {
        data?: Array<{
          id: string;
          name?: string;
          access_token?: string;
          instagram_business_account?: { id: string; username?: string; name?: string };
        }>;
      };
      for (const page of json.data ?? []) {
        discovered.push({
          channel: "facebook_organic",
          accountId: page.id,
          accountName: page.name || `Page ${page.id}`,
          subtitle: "Facebook Page Organic",
          pageAccessToken: page.access_token,
        });
        if (page.instagram_business_account?.id) {
          const ig = page.instagram_business_account;
          discovered.push({
            channel: "instagram_organic",
            accountId: ig.id,
            accountName: ig.username ? `@${ig.username}` : ig.name || `IG ${ig.id}`,
            subtitle: `Instagram Business (${page.name || "linked page"})`,
            pageAccessToken: page.access_token,
          });
        }
      }
    }
  } catch {
    // Non-fatal
  }

  return discovered;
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

  // 3. Google Ads Accessible Customers (when Developer Token is set)
  if (googleAdsDevToken) {
    try {
      const adsRes = await fetch(
        "https://googleads.googleapis.com/v18/customers:listAccessibleCustomers",
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "developer-token": googleAdsDevToken,
          },
        },
      );
      if (adsRes.ok) {
        const json = (await adsRes.json()) as { resourceNames?: string[] };
        for (const resName of json.resourceNames ?? []) {
          const cid = resName.replace(/^customers\//, "");
          discovered.push({
            channel: "google_ads",
            accountId: cid,
            accountName: `Google Ads ${cid}`,
            subtitle: "Google Ads Customer Account",
          });
        }
      }
    } catch {
      // Non-fatal
    }
  }

  return discovered;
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
      const tokenUrl = new URL("https://graph.facebook.com/v22.0/oauth/access_token");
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
      const llUrl = new URL("https://graph.facebook.com/v22.0/oauth/access_token");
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

      tokenPayload = {
        accessToken: finalToken,
        expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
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
      tokenPayload = { accessToken: tokJson.data.access_token };
      discovered = (tokJson.data.advertiser_ids ?? []).map((advId) => ({
        channel: "tiktok_ads" as const,
        accountId: advId,
        accountName: `TikTok Advertiser ${advId}`,
        subtitle: "TikTok Ads Manager",
      }));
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
        error_description?: string;
      };
      if (!tokRes.ok || !tokJson.access_token) {
        throw new Error(tokJson.error_description || "LinkedIn token exchange failed");
      }
      tokenPayload = {
        accessToken: tokJson.access_token,
        expiresAt: new Date(Date.now() + (tokJson.expires_in || 5184000) * 1000).toISOString(),
      };
      const acctRes = await fetch("https://api.linkedin.com/rest/adAccounts?q=search", {
        headers: {
          Authorization: `Bearer ${tokJson.access_token}`,
          "Linkedin-Version": "202501",
          "X-Restli-Protocol-Version": "2.0.0",
        },
      });
      if (acctRes.ok) {
        const acctJson = (await acctRes.json()) as {
          elements?: Array<{ id: number | string; name?: string; currency?: string }>;
        };
        discovered = (acctJson.elements ?? []).map((el) => ({
          channel: "linkedin_ads" as const,
          accountId: String(el.id),
          accountName: el.name || `LinkedIn Account ${el.id}`,
          subtitle: `LinkedIn Ads · ${el.currency || "USD"}`,
        }));
      }
    } else {
      // X OAuth 2.0 + PKCE
      const basic = btoa(`${c.env.X_CLIENT_ID || ""}:${c.env.X_CLIENT_SECRET || ""}`);
      const form = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: callbackUrl,
        code_verifier: stateRow.code_verifier || "",
      });
      const tokRes = await fetch("https://api.twitter.com/2/oauth2/token", {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      });
      const tokJson = (await tokRes.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error_description?: string;
      };
      if (!tokRes.ok || !tokJson.access_token) {
        throw new Error(tokJson.error_description || "X token exchange failed");
      }
      tokenPayload = {
        accessToken: tokJson.access_token,
        refreshToken: tokJson.refresh_token,
        expiresAt: new Date(Date.now() + (tokJson.expires_in || 7200) * 1000).toISOString(),
      };
      const meRes = await fetch("https://api.twitter.com/2/users/me", {
        headers: { Authorization: `Bearer ${tokJson.access_token}` },
      });
      if (meRes.ok) {
        const meJson = (await meRes.json()) as { data?: { id: string; username?: string; name?: string } };
        if (meJson.data) {
          discovered.push({
            channel: "x_ads",
            accountId: meJson.data.id,
            accountName: meJson.data.username ? `@${meJson.data.username}` : meJson.data.name || meJson.data.id,
            subtitle: "X Connected Account",
          });
        }
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "OAuth callback failed";
    return c.redirect(`${settingsBase}&oauth_error=${encodeURIComponent(msg)}`, 302);
  }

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
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId") || "");
  wdb.requireRole("admin");

  const row = await c.env.DB.prepare(
    `SELECT id, provider, discovered_accounts_json, expires_at
     FROM platform_oauth_pending
     WHERE id = ? AND workspace_id = ? AND user_id = ? AND expires_at > ?`,
  )
    .bind(c.req.param("pendingId") || "", wdb.workspaceId, user.id, new Date().toISOString())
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
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId") || "");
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
    `SELECT id, provider, encrypted_token_payload, expires_at
     FROM platform_oauth_pending
     WHERE id = ? AND workspace_id = ? AND user_id = ? AND expires_at > ?`,
  )
    .bind(c.req.param("pendingId"), wdb.workspaceId, user.id, new Date().toISOString())
    .first<{
      id: string;
      provider: OAuthProviderId;
      encrypted_token_payload: string;
      expires_at: string;
    }>();

  if (!row) throw new AccessDeniedError("OAuth selection expired. Please sign in again.");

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

    const connId = createId("con");
    await wdb.upsert("connections", {
      id: connId,
      channel,
      auth_mode: "oauth",
      status: "connected",
      account_id: item.accountId.trim(),
      account_name: item.accountName.trim(),
      encrypted_read_credentials: encryptedRead,
      encrypted_write_credentials: null,
      metadata_json: JSON.stringify({ provider: row.provider, oauthConnected: true }),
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

  // Immediately pull the last 365 days of live performance data for every newly connected account
  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - 364 * 86_400_000).toISOString().slice(0, 10);
  const syncResults = await syncWorkspaceConnections({
    wdb,
    storage: c.env.STORAGE,
    vault,
    startDate,
    endDate,
    connectionIds: createdIds,
    oauthRefresh: {
      googleClientId: c.env.GOOGLE_CLIENT_ID,
      googleClientSecret: c.env.GOOGLE_CLIENT_SECRET,
    },
  });

  return c.json(
    {
      ok: true,
      connectedCount: createdIds.length,
      connectionIds: createdIds,
      syncResults,
    },
    201,
  );
}
