import { createId, sha256Hex, type EnvelopeVault } from "../core/crypto.ts";
import type { ChannelId } from "../core/types.ts";
import type { WorkspaceDB } from "../core/workspace-db.ts";

export interface SyncResult {
  connectionId: string;
  channel: ChannelId;
  accountId: string;
  accountName: string;
  rawR2Key: string;
  rowsUpserted: number;
  creativesMirrored: number;
  syncedAt: string;
  note?: string;
  error?: string;
}

export interface OAuthRefreshConfig {
  googleClientId?: string;
  googleClientSecret?: string;
}

interface ConnectionRow {
  id: string;
  channel: ChannelId;
  auth_mode: string;
  account_id: string;
  account_name: string;
  encrypted_read_credentials: string | null;
  metadata_json: string;
}

interface StoredCredentials {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
  apiKey?: string;
  scope?: string;
}

const META_CONV_ACTIONS = new Set([
  "purchase",
  "omni_purchase",
  "onsite_web_purchase",
  "offsite_conversion.fb_pixel_purchase",
  "lead",
  "onsite_conversion.lead_grouped",
  "onsite_web_lead",
  "offsite_conversion.fb_pixel_lead",
  "complete_registration",
  "offsite_conversion.fb_pixel_complete_registration",
]);

const META_REV_ACTIONS = new Set([
  "purchase",
  "omni_purchase",
  "onsite_web_purchase",
  "offsite_conversion.fb_pixel_purchase",
]);

// Mirrors remote thumbnail bytes into private R2 under workspaces/{workspace_id}/creatives/
// so expiring Meta/TikTok/YouTube CDN signed URLs never break visual creative boards.
async function mirrorCreativeThumbnail(
  wdb: WorkspaceDB,
  storage: R2Bucket,
  sourceUrl: string | undefined,
  assetKeySeed: string,
): Promise<{ r2Key: string | null; phash: string | null }> {
  if (!sourceUrl) return { r2Key: null, phash: null };
  try {
    const res = await fetch(sourceUrl);
    if (!res.ok) return { r2Key: null, phash: null };
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > 8 * 1024 * 1024) {
      return { r2Key: null, phash: null };
    }
    const digest = await crypto.subtle.digest("SHA-256", buf);
    const phash = Array.from(new Uint8Array(digest))
      .slice(0, 8)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const ct = res.headers.get("content-type") || "image/jpeg";
    const ext = ct.includes("png") ? "png" : ct.includes("webp") ? "webp" : "jpg";
    const r2Key = wdb.buildR2Key("creatives", `${assetKeySeed}_${phash}.${ext}`);
    await storage.put(r2Key, buf, {
      httpMetadata: { contentType: ct },
      customMetadata: { workspaceId: wdb.workspaceId, phash },
    });
    return { r2Key, phash };
  } catch {
    return { r2Key: null, phash: null };
  }
}

async function archiveRawJson(
  wdb: WorkspaceDB,
  storage: R2Bucket,
  channel: ChannelId,
  accountId: string,
  payload: unknown,
): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safeAcc = accountId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const key = wdb.buildR2Key("raw", `${channel}/${safeAcc}/${stamp}.json`);
  await storage.put(key, JSON.stringify(payload), {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { workspaceId: wdb.workspaceId, channel, accountId },
  });
  return key;
}

async function maybeRefreshGoogleToken(params: {
  wdb: WorkspaceDB;
  vault: EnvelopeVault;
  ws: { id: string; wrapped_dek: string; kek_version: string };
  conn: ConnectionRow;
  creds: StoredCredentials;
  oauthRefresh?: OAuthRefreshConfig;
}): Promise<string> {
  const token = params.creds.accessToken || "";
  const expMs = params.creds.expiresAt ? Date.parse(params.creds.expiresAt) : 0;
  const needsRefresh =
    Boolean(params.creds.refreshToken) &&
    Boolean(params.oauthRefresh?.googleClientId && params.oauthRefresh?.googleClientSecret) &&
    (!token || (expMs > 0 && expMs - Date.now() < 120_000));

  if (!needsRefresh) return token;

  try {
    const form = new URLSearchParams({
      client_id: params.oauthRefresh!.googleClientId!,
      client_secret: params.oauthRefresh!.googleClientSecret!,
      refresh_token: params.creds.refreshToken!,
      grant_type: "refresh_token",
    });
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (!res.ok) return token;
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) return token;

    const updated: StoredCredentials = {
      ...params.creds,
      accessToken: json.access_token,
      expiresAt: new Date(Date.now() + (json.expires_in || 3600) * 1000).toISOString(),
    };
    const encryptedRead = await params.vault.encryptForWorkspace(
      params.ws.id,
      params.ws.wrapped_dek,
      params.ws.kek_version,
      JSON.stringify(updated),
      `conn:${params.conn.channel}:read`,
    );
    await params.wdb.updateById("connections", params.conn.id, {
      encrypted_read_credentials: encryptedRead,
    });
    return json.access_token;
  } catch {
    return token;
  }
}

export async function syncConnection(params: {
  wdb: WorkspaceDB;
  storage: R2Bucket;
  vault: EnvelopeVault;
  connectionId: string;
  startDate: string;
  endDate: string;
  oauthRefresh?: OAuthRefreshConfig;
}): Promise<SyncResult> {
  const conn = await params.wdb.first<ConnectionRow>(
    `SELECT id, channel, auth_mode, account_id, account_name, encrypted_read_credentials, metadata_json
     FROM connections WHERE workspace_id = ? AND id = ?`,
    params.connectionId,
  );
  if (!conn) {
    throw new Error("Connection not found in this workspace");
  }

  const ws = await params.wdb.getWorkspace();
  let creds: StoredCredentials = {};
  let accessToken = "";
  if (conn.encrypted_read_credentials) {
    const rawCreds = await params.vault.decryptForWorkspace(
      ws.id,
      ws.wrapped_dek,
      ws.kek_version,
      conn.encrypted_read_credentials,
      `conn:${conn.channel}:read`,
    );
    creds = JSON.parse(rawCreds) as StoredCredentials;
    accessToken = creds.accessToken || creds.apiKey || "";
  }

  if (conn.channel === "ga4" || conn.channel === "youtube_organic" || conn.channel === "google_ads") {
    accessToken = await maybeRefreshGoogleToken({
      wdb: params.wdb,
      vault: params.vault,
      ws,
      conn,
      creds,
      oauthRefresh: params.oauthRefresh,
    });
  }

  const syncedAt = new Date().toISOString();
  let rowsUpserted = 0;
  let creativesMirrored = 0;
  let rawPayload: unknown = { channel: conn.channel, accountId: conn.account_id, syncedAt };
  let note: string | undefined;

  try {
    if (conn.channel === "meta_ads" && accessToken) {
      const actId = conn.account_id.startsWith("act_") ? conn.account_id : `act_${conn.account_id}`;
      let accountCurrency = ws.currency;

      // 1a. Fetch account currency and metadata
      try {
        const metaAccRes = await fetch(
          `https://graph.facebook.com/v22.0/${actId}?fields=id,name,currency,account_status`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );
        if (metaAccRes.ok) {
          const metaAcc = (await metaAccRes.json()) as { currency?: string };
          if (metaAcc.currency) accountCurrency = metaAcc.currency;
        }
      } catch {
        // Use workspace currency fallback
      }

      // 1b. Fetch campaigns list so campaign names, objectives, and statuses stay current
      const campaignMeta = new Map<string, { name: string; status: string; objective?: string; dailyBudget?: number }>();
      try {
        const campRes = await fetch(
          `https://graph.facebook.com/v22.0/${actId}/campaigns?fields=id,name,status,effective_status,objective,daily_budget&limit=100`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );
        if (campRes.ok) {
          const campJson = (await campRes.json()) as {
            data?: Array<{
              id: string;
              name?: string;
              status?: string;
              effective_status?: string;
              objective?: string;
              daily_budget?: string;
            }>;
          };
          for (const cmp of campJson.data ?? []) {
            const dailyBudget = cmp.daily_budget ? Number(cmp.daily_budget) / 100 : undefined;
            campaignMeta.set(cmp.id, {
              name: cmp.name || `Campaign ${cmp.id}`,
              status: cmp.effective_status || cmp.status || "ACTIVE",
              objective: cmp.objective,
              dailyBudget,
            });
            await upsertCampaign(
              params.wdb,
              "meta_ads",
              conn.account_id,
              cmp.id,
              cmp.name || `Campaign ${cmp.id}`,
              accountCurrency,
              cmp.effective_status || cmp.status || "ACTIVE",
              cmp.objective,
              dailyBudget,
            );
          }
        }
      } catch {
        // Non-fatal: continue to insights
      }

      // 1c. Fetch creative thumbnails for recent ads (capped at 40 to keep Worker fast)
      const adCreativeMap = new Map<string, { title?: string; body?: string; thumbUrl?: string }>();
      try {
        const adsRes = await fetch(
          `https://graph.facebook.com/v22.0/${actId}/ads?fields=id,name,creative{id,title,body,thumbnail_url,image_url}&limit=40`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );
        if (adsRes.ok) {
          const adsJson = (await adsRes.json()) as {
            data?: Array<{
              id: string;
              name?: string;
              creative?: { id?: string; title?: string; body?: string; thumbnail_url?: string; image_url?: string };
            }>;
          };
          for (const ad of adsJson.data ?? []) {
            if (ad.id && ad.creative) {
              adCreativeMap.set(ad.id, {
                title: ad.creative.title || ad.name,
                body: ad.creative.body,
                thumbUrl: ad.creative.image_url || ad.creative.thumbnail_url,
              });
            }
          }
        }
      } catch {
        // Non-fatal
      }

      // 1d. Pull paginated daily insights in <=90-day windows so large accounts (e.g. agency/brand portfolios)
      // never hit Meta Graph API synchronous timeout ("An unknown error occurred", code 1).
      const cmpFields = [
        "date_start",
        "campaign_id",
        "campaign_name",
        "spend",
        "impressions",
        "reach",
        "clicks",
        "frequency",
        "actions",
        "action_values",
        "video_thruplay_watched_actions",
      ].join(",");

      const collectInsights = async (initialUrl: string, maxPages = 4) => {
        const rows: Array<Record<string, unknown>> = [];
        let nextUrl: string | undefined = initialUrl;
        let pages = 0;
        while (nextUrl && pages < maxPages) {
          const res = await fetch(nextUrl, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          const json = (await res.json()) as {
            data?: Array<Record<string, unknown>>;
            paging?: { next?: string };
            error?: { message?: string; code?: number };
          };
          if (!res.ok || json.error) {
            throw new Error(json.error?.message || `Meta Graph API returned HTTP ${res.status}`);
          }
          rows.push(...(json.data ?? []));
          nextUrl = json.paging?.next;
          pages++;
        }
        return rows;
      };

      // Split startDate..endDate into <=90-day chunks (newest first)
      const chunks: Array<{ since: string; until: string }> = [];
      let cursorEnd = new Date(`${params.endDate}T00:00:00Z`).getTime();
      const hardStart = new Date(`${params.startDate}T00:00:00Z`).getTime();
      while (cursorEnd >= hardStart && chunks.length < 5) {
        const chunkStart = Math.max(hardStart, cursorEnd - 89 * 86_400_000);
        chunks.push({
          since: new Date(chunkStart).toISOString().slice(0, 10),
          until: new Date(cursorEnd).toISOString().slice(0, 10),
        });
        cursorEnd = chunkStart - 86_400_000;
      }

      const insightRows: Array<Record<string, unknown>> = [];
      for (const chunk of chunks) {
        const tr = encodeURIComponent(JSON.stringify(chunk));
        try {
          const chunkRows = await collectInsights(
            `https://graph.facebook.com/v22.0/${actId}/insights?level=campaign&time_increment=1&fields=${cmpFields}&time_range=${tr}&limit=250`,
            4,
          );
          insightRows.push(...chunkRows);
        } catch {
          // Fallback to monthly/summary campaign totals if daily chunk times out on very high-volume accounts
          const summaryRows = await collectInsights(
            `https://graph.facebook.com/v22.0/${actId}/insights?level=campaign&time_increment=monthly&fields=${cmpFields}&time_range=${tr}&limit=250`,
            2,
          );
          insightRows.push(...summaryRows);
        }
      }

      // Also upsert recent ad creatives (metadata + thumbnails) for Creative Studio even when insights run at campaign level
      let mirroredAdThumbs = 0;
      for (const [extAd, adInfo] of adCreativeMap.entries()) {
        let r2ThumbKey: string | null = null;
        let phash: string | null = null;
        if (adInfo.thumbUrl && mirroredAdThumbs < 8) {
          const mirrored = await mirrorCreativeThumbnail(
            params.wdb,
            params.storage,
            adInfo.thumbUrl,
            `meta_${extAd}`,
          );
          r2ThumbKey = mirrored.r2Key;
          phash = mirrored.phash;
          if (r2ThumbKey) {
            mirroredAdThumbs++;
            creativesMirrored++;
          }
        }
        await upsertCreative(params.wdb, {
          channel: "meta_ads",
          sourceType: "paid",
          externalId: extAd,
          title: adInfo.title || `Meta Ad ${extAd}`,
          caption: adInfo.body,
          r2ThumbKey,
          phash: phash || (await sha256Hex(`meta:${extAd}`)).slice(0, 16),
        });
      }

      rawPayload = {
        channel: "meta_ads",
        accountId: conn.account_id,
        currency: accountCurrency,
        campaignCount: campaignMeta.size,
        insightCount: insightRows.length,
        sample: insightRows.slice(0, 25),
      };

      // Idempotent replace for this account's synced date window
      await params.wdb.deleteMetricsRange("meta_ads", conn.account_id, params.startDate, params.endDate);

      const cmpIdCache = new Map<string, string>();
      const creativeIdCache = new Map<string, string>();
      let mirroredThisSync = 0;

      for (const item of insightRows) {
        const date = String(item.date_start || params.endDate);
        const extCmp = String(item.campaign_id || "unknown");
        const cmpInfo = campaignMeta.get(extCmp);
        const cmpName = String(item.campaign_name || cmpInfo?.name || "Meta Campaign");

        let cmpId = cmpIdCache.get(extCmp);
        if (!cmpId) {
          cmpId = await upsertCampaign(
            params.wdb,
            "meta_ads",
            conn.account_id,
            extCmp,
            cmpName,
            accountCurrency,
            cmpInfo?.status,
            cmpInfo?.objective,
            cmpInfo?.dailyBudget,
          );
          cmpIdCache.set(extCmp, cmpId);
        }

        let creativeId: string | null = null;
        if (item.ad_id) {
          const extAd = String(item.ad_id);
          creativeId = creativeIdCache.get(extAd) ?? null;
          if (!creativeId) {
            const adInfo = adCreativeMap.get(extAd);
            let r2ThumbKey: string | null = null;
            let phash: string | null = null;
            if (adInfo?.thumbUrl && mirroredThisSync < 12) {
              const mirrored = await mirrorCreativeThumbnail(
                params.wdb,
                params.storage,
                adInfo.thumbUrl,
                `meta_${extAd}`,
              );
              r2ThumbKey = mirrored.r2Key;
              phash = mirrored.phash;
              if (r2ThumbKey) {
                mirroredThisSync++;
                creativesMirrored++;
              }
            }
            creativeId = await upsertCreative(params.wdb, {
              channel: "meta_ads",
              sourceType: "paid",
              externalId: extAd,
              title: String(item.ad_name || adInfo?.title || "Meta Ad"),
              caption: adInfo?.body,
              r2ThumbKey,
              phash: phash || (await sha256Hex(`meta:${extAd}`)).slice(0, 16),
            });
            creativeIdCache.set(extAd, creativeId);
          }
        }

        const actions = (item.actions as Array<{ action_type: string; value: string }>) ?? [];
        const actionValues = (item.action_values as Array<{ action_type: string; value: string }>) ?? [];
        const conversions = actions
          .filter((a) => META_CONV_ACTIONS.has(a.action_type))
          .reduce((sum, a) => sum + Number(a.value || 0), 0);
        const revenue = actionValues
          .filter((a) => META_REV_ACTIONS.has(a.action_type))
          .reduce((sum, a) => sum + Number(a.value || 0), 0);
        const video3s = actions
          .filter((a) => a.action_type === "video_view")
          .reduce((sum, a) => sum + Number(a.value || 0), 0);
        const thruplays = ((item.video_thruplay_watched_actions as Array<{ value: string }>) ?? []).reduce(
          (sum, a) => sum + Number(a.value || 0),
          0,
        );

        await params.wdb.insert("daily_metrics", {
          id: createId("met"),
          date,
          channel: "meta_ads",
          source_type: "paid",
          account_id: conn.account_id,
          campaign_id: cmpId,
          creative_id: creativeId,
          attribution_window: "7d_click_1d_view",
          currency: accountCurrency,
          spend: Number(item.spend || 0),
          impressions: Number(item.impressions || 0),
          reach: Number(item.reach || 0),
          clicks: Number(item.clicks || 0),
          video_3s_views: video3s,
          video_thruplays: thruplays,
          conversions,
          revenue,
          frequency: Number(item.frequency || 0),
        });
        rowsUpserted++;
      }
      if (rowsUpserted === 0 && campaignMeta.size > 0) {
        note = `Synced ${campaignMeta.size} Meta campaigns; no spend/impression rows found between ${params.startDate} and ${params.endDate}.`;
      }
    } else if (conn.channel === "ga4" && accessToken) {
      const propertyId = conn.account_id.replace(/^properties\//, "");
      const url = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;
      const runGa4 = async (convMetric: "keyEvents" | "conversions") =>
        fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            dateRanges: [{ startDate: params.startDate, endDate: params.endDate }],
            dimensions: [{ name: "date" }, { name: "sessionDefaultChannelGroup" }],
            metrics: [{ name: "sessions" }, { name: convMetric }, { name: "totalRevenue" }, { name: "activeUsers" }],
            limit: 10000,
          }),
        });

      let res = await runGa4("keyEvents");
      if (!res.ok && res.status === 400) {
        res = await runGa4("conversions");
      }
      const json = (await res.json()) as {
        rows?: Array<{ dimensionValues: Array<{ value: string }>; metricValues: Array<{ value: string }> }>;
        error?: { message?: string };
      };
      if (!res.ok || json.error) {
        throw new Error(json.error?.message || `GA4 Data API returned HTTP ${res.status}`);
      }
      rawPayload = json;

      await params.wdb.deleteMetricsRange("ga4", conn.account_id, params.startDate, params.endDate);

      for (const row of json.rows ?? []) {
        const rawDate = row.dimensionValues[0]?.value ?? "";
        const date =
          rawDate.length === 8
            ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
            : params.endDate;
        const sessions = Number(row.metricValues[0]?.value || 0);
        const conversions = Number(row.metricValues[1]?.value || 0);
        const revenue = Number(row.metricValues[2]?.value || 0);
        const users = Number(row.metricValues[3]?.value || 0);

        await params.wdb.insert("daily_metrics", {
          id: createId("met"),
          date,
          channel: "ga4",
          source_type: "web",
          account_id: conn.account_id,
          attribution_window: "ga4_data_driven",
          currency: ws.currency,
          sessions,
          reach: users,
          conversions,
          revenue,
        });
        rowsUpserted++;
      }
    } else if (conn.channel === "facebook_organic" && accessToken) {
      const url = `https://graph.facebook.com/v22.0/${conn.account_id}/posts?fields=id,message,created_time,permalink_url,full_picture,shares,likes.summary(true),comments.summary(true)&limit=40`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      const json = (await res.json()) as {
        data?: Array<{
          id: string;
          message?: string;
          created_time?: string;
          permalink_url?: string;
          full_picture?: string;
          shares?: { count?: number };
          likes?: { summary?: { total_count?: number } };
          comments?: { summary?: { total_count?: number } };
        }>;
        error?: { message?: string };
      };
      if (!res.ok || json.error) {
        throw new Error(json.error?.message || `Facebook Page API returned HTTP ${res.status}`);
      }
      rawPayload = json;
      await params.wdb.deleteMetricsRange("facebook_organic", conn.account_id, params.startDate, params.endDate);

      for (const post of json.data ?? []) {
        const date = String(post.created_time || syncedAt).slice(0, 10);
        if (date < params.startDate || date > params.endDate) continue;

        let r2ThumbKey: string | null = null;
        let phash: string | null = null;
        if (post.full_picture && creativesMirrored < 10) {
          const mirrored = await mirrorCreativeThumbnail(params.wdb, params.storage, post.full_picture, `fb_${post.id}`);
          r2ThumbKey = mirrored.r2Key;
          phash = mirrored.phash;
          if (r2ThumbKey) creativesMirrored++;
        }

        const creativeId = await upsertCreative(params.wdb, {
          channel: "facebook_organic",
          sourceType: "organic",
          externalId: post.id,
          title: String(post.message || "Facebook Page Post").slice(0, 100),
          caption: post.message,
          r2ThumbKey,
          phash: phash || (await sha256Hex(`fb:${post.id}`)).slice(0, 16),
          mediaType: "image",
          landingUrl: post.permalink_url,
        });

        await params.wdb.insert("daily_metrics", {
          id: createId("met"),
          date,
          channel: "facebook_organic",
          source_type: "organic",
          account_id: conn.account_id,
          creative_id: creativeId,
          attribution_window: "organic_lifetime",
          currency: ws.currency,
          organic_likes: Number(post.likes?.summary?.total_count || 0),
          organic_comments: Number(post.comments?.summary?.total_count || 0),
          organic_shares: Number(post.shares?.count || 0),
        });
        rowsUpserted++;
      }
    } else if (conn.channel === "youtube_organic" && accessToken) {
      const chRes = await fetch(
        `https://www.googleapis.com/youtube/v3/channels?part=contentDetails,statistics,snippet&id=${encodeURIComponent(conn.account_id)}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      const chJson = (await chRes.json()) as {
        items?: Array<{
          contentDetails?: { relatedPlaylists?: { uploads?: string } };
          statistics?: { viewCount?: string; subscriberCount?: string };
        }>;
        error?: { message?: string };
      };
      if (!chRes.ok || chJson.error) {
        throw new Error(chJson.error?.message || `YouTube API returned HTTP ${chRes.status}`);
      }
      const uploadsId = chJson.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
      rawPayload = chJson;
      await params.wdb.deleteMetricsRange("youtube_organic", conn.account_id, params.startDate, params.endDate);

      if (uploadsId) {
        const plRes = await fetch(
          `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(uploadsId)}&maxResults=25`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );
        if (plRes.ok) {
          const plJson = (await plRes.json()) as {
            items?: Array<{ contentDetails?: { videoId?: string } }>;
          };
          const videoIds = (plJson.items ?? [])
            .map((it) => it.contentDetails?.videoId)
            .filter((id): id is string => Boolean(id));
          if (videoIds.length > 0) {
            const vidRes = await fetch(
              `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${encodeURIComponent(videoIds.join(","))}`,
              { headers: { Authorization: `Bearer ${accessToken}` } },
            );
            if (vidRes.ok) {
              const vidJson = (await vidRes.json()) as {
                items?: Array<{
                  id: string;
                  snippet?: {
                    title?: string;
                    description?: string;
                    publishedAt?: string;
                    thumbnails?: { high?: { url?: string }; medium?: { url?: string } };
                  };
                  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
                }>;
              };
              rawPayload = { channel: chJson.items?.[0], videos: vidJson.items ?? [] };
              for (const v of vidJson.items ?? []) {
                const date = String(v.snippet?.publishedAt || syncedAt).slice(0, 10);
                if (date < params.startDate || date > params.endDate) continue;
                const thumbUrl = v.snippet?.thumbnails?.high?.url || v.snippet?.thumbnails?.medium?.url;
                let r2ThumbKey: string | null = null;
                let phash: string | null = null;
                if (thumbUrl && creativesMirrored < 10) {
                  const mirrored = await mirrorCreativeThumbnail(params.wdb, params.storage, thumbUrl, `yt_${v.id}`);
                  r2ThumbKey = mirrored.r2Key;
                  phash = mirrored.phash;
                  if (r2ThumbKey) creativesMirrored++;
                }
                const creativeId = await upsertCreative(params.wdb, {
                  channel: "youtube_organic",
                  sourceType: "organic",
                  externalId: v.id,
                  title: String(v.snippet?.title || "YouTube Video").slice(0, 120),
                  caption: String(v.snippet?.description || "").slice(0, 400),
                  r2ThumbKey,
                  phash: phash || (await sha256Hex(`yt:${v.id}`)).slice(0, 16),
                  mediaType: "video",
                  landingUrl: `https://youtube.com/watch?v=${v.id}`,
                });
                const views = Number(v.statistics?.viewCount || 0);
                await params.wdb.insert("daily_metrics", {
                  id: createId("met"),
                  date,
                  channel: "youtube_organic",
                  source_type: "organic",
                  account_id: conn.account_id,
                  creative_id: creativeId,
                  attribution_window: "organic_lifetime",
                  currency: ws.currency,
                  impressions: views,
                  reach: views,
                  organic_likes: Number(v.statistics?.likeCount || 0),
                  organic_comments: Number(v.statistics?.commentCount || 0),
                });
                rowsUpserted++;
              }
            }
          }
        }
      }
    } else if (conn.channel === "instagram_organic" && accessToken) {
      const url = `https://graph.facebook.com/v22.0/${conn.account_id}/media?fields=id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count&limit=50`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      const json = (await res.json()) as {
        data?: Array<Record<string, unknown>>;
        error?: { message?: string };
      };
      if (!res.ok || json.error) {
        throw new Error(json.error?.message || `Instagram Graph API returned HTTP ${res.status}`);
      }
      rawPayload = json;
      await params.wdb.deleteMetricsRange("instagram_organic", conn.account_id, params.startDate, params.endDate);
      for (const post of json.data ?? []) {
        const extId = String(post.id || createId("ig"));
        const thumbUrl = String(post.thumbnail_url || post.media_url || "");
        const mirrored = await mirrorCreativeThumbnail(params.wdb, params.storage, thumbUrl || undefined, `ig_${extId}`);
        if (mirrored.r2Key) creativesMirrored++;

        const creativeId = await upsertCreative(params.wdb, {
          channel: "instagram_organic",
          sourceType: "organic",
          externalId: extId,
          title: String(post.caption || "Instagram Post").slice(0, 100),
          caption: String(post.caption || ""),
          r2ThumbKey: mirrored.r2Key,
          phash: mirrored.phash || (await sha256Hex(`ig:${extId}`)).slice(0, 16),
          mediaType: String(post.media_type || "").toLowerCase().includes("video") ? "video" : "image",
          landingUrl: String(post.permalink || ""),
        });

        const date = String(post.timestamp || syncedAt).slice(0, 10);
        await params.wdb.insert("daily_metrics", {
          id: createId("met"),
          date,
          channel: "instagram_organic",
          source_type: "organic",
          account_id: conn.account_id,
          creative_id: creativeId,
          attribution_window: "organic_lifetime",
          currency: ws.currency,
          organic_likes: Number(post.like_count || 0),
          organic_comments: Number(post.comments_count || 0),
        });
        rowsUpserted++;
      }
    } else if (conn.channel === "windsor" && accessToken) {
      const fields = "date,source,campaign,clicks,impressions,spend,revenue,conversions";
      const url = `https://connectors.windsor.ai/all?api_key=${encodeURIComponent(accessToken)}&date_from=${params.startDate}&date_to=${params.endDate}&fields=${fields}`;
      const res = await fetch(url);
      const json = (await res.json()) as { data?: Array<Record<string, unknown>> };
      if (!res.ok) throw new Error(`Windsor.ai returned HTTP ${res.status}`);
      rawPayload = json;
      for (const row of json.data ?? []) {
        const src = String(row.source || "windsor").toLowerCase();
        const mappedChannel = src.includes("facebook")
          ? "meta_ads"
          : src.includes("tiktok")
            ? "tiktok_ads"
            : src.includes("linkedin")
              ? "linkedin_ads"
              : src.includes("twitter") || src === "x"
                ? "x_ads"
                : src.includes("google")
                  ? "google_ads"
                  : "windsor";
        await params.wdb.insert("daily_metrics", {
          id: createId("met"),
          date: String(row.date || params.endDate),
          channel: mappedChannel,
          source_type: "paid",
          account_id: conn.account_id,
          attribution_window: "windsor_bridge",
          currency: ws.currency,
          spend: Number(row.spend || 0),
          impressions: Number(row.impressions || 0),
          clicks: Number(row.clicks || 0),
          conversions: Number(row.conversions || 0),
          revenue: Number(row.revenue || 0),
        });
        rowsUpserted++;
      }
    } else {
      note = accessToken
        ? `${conn.channel} adapter authenticated and archived snapshot.`
        : `${conn.channel} connection is registered without an active OAuth token yet.`;
    }

    const rawR2Key = await archiveRawJson(params.wdb, params.storage, conn.channel, conn.account_id, rawPayload);

    await params.wdb.updateById("connections", conn.id, {
      last_synced_at: syncedAt,
      last_error: null,
      status: "connected",
    });

    await params.wdb.logAudit({
      action: "connector.synced",
      resourceType: "connection",
      resourceId: conn.id,
      summary: `Synced ${conn.channel} (${conn.account_name}: ${rowsUpserted} rows, ${creativesMirrored} thumbnails mirrored)`,
      payload: { rawR2Key, rowsUpserted, creativesMirrored, note },
    });

    return {
      connectionId: conn.id,
      channel: conn.channel,
      accountId: conn.account_id,
      accountName: conn.account_name,
      rawR2Key,
      rowsUpserted,
      creativesMirrored,
      syncedAt,
      note,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown sync error";
    const status = message.includes("401") || message.includes("expired") || message.includes("OAuthException")
      ? "needs_reauth"
      : "error";
    await params.wdb.updateById("connections", conn.id, {
      last_error: message.slice(0, 500),
      status,
    });
    throw err;
  }
}

export async function syncWorkspaceConnections(params: {
  wdb: WorkspaceDB;
  storage: R2Bucket;
  vault: EnvelopeVault;
  startDate: string;
  endDate: string;
  connectionIds?: string[];
  oauthRefresh?: OAuthRefreshConfig;
}): Promise<SyncResult[]> {
  const all = await params.wdb.all<ConnectionRow>(
    `SELECT id, channel, auth_mode, account_id, account_name, encrypted_read_credentials, metadata_json
     FROM connections WHERE workspace_id = ?`,
  );
  const targets = params.connectionIds?.length
    ? all.filter((c) => params.connectionIds!.includes(c.id))
    : all;

  const settled = await Promise.all(
    targets.map(async (conn): Promise<SyncResult> => {
      try {
        return await syncConnection({
          wdb: params.wdb,
          storage: params.storage,
          vault: params.vault,
          connectionId: conn.id,
          startDate: params.startDate,
          endDate: params.endDate,
          oauthRefresh: params.oauthRefresh,
        });
      } catch (err) {
        return {
          connectionId: conn.id,
          channel: conn.channel,
          accountId: conn.account_id,
          accountName: conn.account_name,
          rawR2Key: "",
          rowsUpserted: 0,
          creativesMirrored: 0,
          syncedAt: new Date().toISOString(),
          error: err instanceof Error ? err.message : "Sync failed",
        };
      }
    }),
  );

  return settled;
}

async function upsertCampaign(
  wdb: WorkspaceDB,
  channel: string,
  accountId: string,
  externalId: string,
  name: string,
  currency: string,
  status = "ACTIVE",
  objective?: string,
  dailyBudget?: number,
): Promise<string> {
  const existing = await wdb.first<{ id: string }>(
    `SELECT id FROM campaigns WHERE workspace_id = ? AND channel = ? AND external_id = ?`,
    channel,
    externalId,
  );
  if (existing) {
    await wdb.updateById("campaigns", existing.id, {
      name,
      status,
      currency,
      ...(objective ? { objective } : {}),
      ...(dailyBudget !== undefined ? { daily_budget: dailyBudget } : {}),
    });
    return existing.id;
  }
  const id = createId("cmp");
  await wdb.insert("campaigns", {
    id,
    channel,
    external_id: externalId,
    account_id: accountId,
    name,
    status,
    objective: objective ?? null,
    daily_budget: dailyBudget ?? null,
    currency,
  });
  return id;
}

async function upsertCreative(
  wdb: WorkspaceDB,
  input: {
    channel: string;
    sourceType: "paid" | "organic";
    externalId: string;
    title: string;
    caption?: string;
    r2ThumbKey?: string | null;
    phash?: string | null;
    mediaType?: "image" | "video" | "carousel" | "text";
    landingUrl?: string;
  },
): Promise<string> {
  const existing = await wdb.first<{ id: string; r2_thumb_key: string | null }>(
    `SELECT id, r2_thumb_key FROM creative_assets WHERE workspace_id = ? AND channel = ? AND source_type = ? AND external_id = ?`,
    input.channel,
    input.sourceType,
    input.externalId,
  );
  if (existing) {
    if (input.r2ThumbKey && !existing.r2_thumb_key) {
      await wdb.updateById("creative_assets", existing.id, {
        r2_thumb_key: input.r2ThumbKey,
        title: input.title,
      });
    }
    return existing.id;
  }
  const id = createId("crt");
  await wdb.insert("creative_assets", {
    id,
    channel: input.channel,
    source_type: input.sourceType,
    external_id: input.externalId,
    phash: input.phash ?? null,
    media_type: input.mediaType ?? "image",
    title: input.title,
    caption: input.caption ?? null,
    r2_thumb_key: input.r2ThumbKey ?? null,
    landing_url: input.landingUrl ?? null,
  });
  return id;
}
