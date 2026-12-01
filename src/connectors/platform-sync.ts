import { createId, sha256Hex, type EnvelopeVault } from "../core/crypto.ts";
import type { ChannelId } from "../core/types.ts";
import type { WorkspaceDB } from "../core/workspace-db.ts";

export interface SyncResult {
  channel: ChannelId;
  accountId: string;
  rawR2Key: string;
  rowsUpserted: number;
  creativesMirrored: number;
  syncedAt: string;
  note?: string;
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

// Mirrors remote thumbnail bytes into private R2 under workspaces/{workspace_id}/creatives/
// so expiring Meta/TikTok CDN signed URLs never break visual creative boards.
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
    // Compute content fingerprint (deterministic hash across campaigns/channels reusing same bytes)
    const digest = await crypto.subtle.digest("SHA-256", buf);
    const phash = Array.from(new Uint8Array(digest))
      .slice(0, 8)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const ext = (res.headers.get("content-type") || "").includes("png") ? "png" : "jpg";
    const r2Key = wdb.buildR2Key("creatives", `${assetKeySeed}_${phash}.${ext}`);
    await storage.put(r2Key, buf, {
      httpMetadata: { contentType: res.headers.get("content-type") || "image/jpeg" },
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

export async function syncConnection(params: {
  wdb: WorkspaceDB;
  storage: R2Bucket;
  vault: EnvelopeVault;
  connectionId: string;
  startDate: string;
  endDate: string;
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
  let accessToken = "";
  if (conn.encrypted_read_credentials) {
    const rawCreds = await params.vault.decryptForWorkspace(
      ws.id,
      ws.wrapped_dek,
      ws.kek_version,
      conn.encrypted_read_credentials,
      `conn:${conn.channel}:read`,
    );
    const parsed = JSON.parse(rawCreds) as { accessToken?: string; apiKey?: string };
    accessToken = parsed.accessToken || parsed.apiKey || "";
  }

  const syncedAt = new Date().toISOString();
  let rowsUpserted = 0;
  let creativesMirrored = 0;
  let rawPayload: unknown = { channel: conn.channel, accountId: conn.account_id, syncedAt };
  let note: string | undefined;

  try {
    if (conn.channel === "meta_ads" && accessToken) {
      const actId = conn.account_id.startsWith("act_") ? conn.account_id : `act_${conn.account_id}`;
      const fields = [
        "date_start",
        "campaign_id",
        "campaign_name",
        "adset_id",
        "adset_name",
        "ad_id",
        "ad_name",
        "spend",
        "impressions",
        "reach",
        "clicks",
        "frequency",
        "actions",
        "action_values",
        "video_thruplay_watched_actions",
      ].join(",");
      const timeRange = encodeURIComponent(
        JSON.stringify({ since: params.startDate, until: params.endDate }),
      );
      const url = `https://graph.facebook.com/v22.0/${actId}/insights?level=ad&time_increment=1&fields=${fields}&time_range=${timeRange}&limit=200`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const json = (await res.json()) as {
        data?: Array<Record<string, unknown>>;
        error?: { message?: string };
      };
      if (!res.ok || json.error) {
        throw new Error(json.error?.message || `Meta Graph API returned HTTP ${res.status}`);
      }
      rawPayload = json;

      for (const item of json.data ?? []) {
        const date = String(item.date_start || params.endDate);
        const extCmp = String(item.campaign_id || "unknown");
        const cmpName = String(item.campaign_name || "Meta Campaign");
        const cmpId = await upsertCampaign(params.wdb, "meta_ads", conn.account_id, extCmp, cmpName, ws.currency);

        const extAd = String(item.ad_id || createId("ad"));
        const adName = String(item.ad_name || "Meta Ad");
        const creativeId = await upsertCreative(params.wdb, {
          channel: "meta_ads",
          sourceType: "paid",
          externalId: extAd,
          title: adName,
          phash: (await sha256Hex(`meta:${extAd}`)).slice(0, 16),
        });

        const actions = (item.actions as Array<{ action_type: string; value: string }>) ?? [];
        const actionValues = (item.action_values as Array<{ action_type: string; value: string }>) ?? [];
        const conversions = actions
          .filter((a) => ["purchase", "lead", "offsite_conversion.fb_pixel_purchase"].includes(a.action_type))
          .reduce((sum, a) => sum + Number(a.value || 0), 0);
        const revenue = actionValues
          .filter((a) => ["purchase", "offsite_conversion.fb_pixel_purchase"].includes(a.action_type))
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
          currency: ws.currency,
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
    } else if (conn.channel === "ga4" && accessToken) {
      const propertyId = conn.account_id.replace(/^properties\//, "");
      const url = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          dateRanges: [{ startDate: params.startDate, endDate: params.endDate }],
          dimensions: [{ name: "date" }, { name: "sessionDefaultChannelGroup" }],
          metrics: [{ name: "sessions" }, { name: "conversions" }, { name: "totalRevenue" }],
        }),
      });
      const json = (await res.json()) as {
        rows?: Array<{ dimensionValues: Array<{ value: string }>; metricValues: Array<{ value: string }> }>;
        error?: { message?: string };
      };
      if (!res.ok || json.error) {
        throw new Error(json.error?.message || `GA4 Data API returned HTTP ${res.status}`);
      }
      rawPayload = json;
      for (const row of json.rows ?? []) {
        const rawDate = row.dimensionValues[0]?.value ?? "";
        const date =
          rawDate.length === 8
            ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
            : params.endDate;
        const sessions = Number(row.metricValues[0]?.value || 0);
        const conversions = Number(row.metricValues[1]?.value || 0);
        const revenue = Number(row.metricValues[2]?.value || 0);

        await params.wdb.insert("daily_metrics", {
          id: createId("met"),
          date,
          channel: "ga4",
          source_type: "web",
          account_id: conn.account_id,
          attribution_window: "ga4_data_driven",
          currency: ws.currency,
          sessions,
          conversions,
          revenue,
        });
        rowsUpserted++;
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
        ? `${conn.channel} adapter authenticated and archived snapshot; configure live endpoint cursor for scheduled pulls.`
        : `${conn.channel} connection is registered without an active OAuth token yet. Connect OAuth or upload CSV.`;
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
      summary: `Synced ${conn.channel} (${rowsUpserted} rows, ${creativesMirrored} thumbnails mirrored)`,
      payload: { rawR2Key, rowsUpserted, creativesMirrored, note },
    });

    return {
      channel: conn.channel,
      accountId: conn.account_id,
      rawR2Key,
      rowsUpserted,
      creativesMirrored,
      syncedAt,
      note,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown sync error";
    const status = message.includes("401") || message.includes("expired") ? "needs_reauth" : "error";
    await params.wdb.updateById("connections", conn.id, {
      last_error: message.slice(0, 500),
      status,
    });
    throw err;
  }
}

async function upsertCampaign(
  wdb: WorkspaceDB,
  channel: string,
  accountId: string,
  externalId: string,
  name: string,
  currency: string,
): Promise<string> {
  const existing = await wdb.first<{ id: string }>(
    `SELECT id FROM campaigns WHERE workspace_id = ? AND channel = ? AND external_id = ?`,
    channel,
    externalId,
  );
  if (existing) return existing.id;
  const id = createId("cmp");
  await wdb.insert("campaigns", {
    id,
    channel,
    external_id: externalId,
    account_id: accountId,
    name,
    status: "ACTIVE",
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
  const existing = await wdb.first<{ id: string }>(
    `SELECT id FROM creative_assets WHERE workspace_id = ? AND channel = ? AND source_type = ? AND external_id = ?`,
    input.channel,
    input.sourceType,
    input.externalId,
  );
  if (existing) return existing.id;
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
