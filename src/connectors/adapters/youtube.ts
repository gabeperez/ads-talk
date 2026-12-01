import { fetchJson } from "../http.ts";
import { type MetricInput, mirrorThumbnail, upsertCreative, upsertMetrics } from "../store.ts";
import type { AdapterContext, AdapterResult, ChannelAdapter } from "./types.ts";

// YouTube Analytics API v2 (channel daily totals) plus YouTube Data API v3 (recent uploads
// with lifetime statistics and thumbnails).
// Docs: developers.google.com/youtube/analytics/reference/reports/query
//       developers.google.com/youtube/v3/docs/videos/list
export const YT_ANALYTICS_BASE = "https://youtubeanalytics.googleapis.com/v2";
export const YT_DATA_BASE = "https://www.googleapis.com/youtube/v3";

const PLATFORM = "YouTube";
const MAX_THUMBNAILS_PER_RUN = 20;
// Most recent uploads refreshed per run. videos.list accepts up to 50 ids per call.
const RECENT_VIDEOS = 50;

// Daily channel totals have no creative dimension. Per-video rows are lifetime totals on
// the publish date (same convention as meta-organic). Both live in daily_metrics, so the
// distinct windows let queries pick one view and avoid double counting.
export const YT_CHANNEL_DAILY_WINDOW = "youtube_channel_daily";
export const YT_VIDEO_LIFETIME_WINDOW = "lifetime_to_date";

interface AnalyticsReport {
  columnHeaders?: Array<{ name: string }>;
  rows?: Array<Array<string | number>>;
}

interface PlaylistItemsPage {
  items?: Array<{ contentDetails?: { videoId?: string; videoPublishedAt?: string } }>;
  nextPageToken?: string;
}

interface VideosPage {
  items?: Array<{
    id: string;
    snippet?: {
      title?: string;
      description?: string;
      publishedAt?: string;
      thumbnails?: Record<string, { url?: string } | undefined>;
    };
    statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
  }>;
}

function authHeaders(ctx: AdapterContext): Record<string, string> {
  return { Authorization: `Bearer ${ctx.credentials.accessToken}` };
}

function bestThumb(thumbs: Record<string, { url?: string } | undefined> | undefined): string | undefined {
  if (!thumbs) return undefined;
  for (const size of ["high", "medium", "standard", "maxres", "default"]) {
    const url = thumbs[size]?.url;
    if (url) return url;
  }
  return undefined;
}

// Maps an Analytics report into objects keyed by column name.
export function reportRows(report: AnalyticsReport): Array<Record<string, string | number>> {
  const cols = (report.columnHeaders ?? []).map((c) => c.name);
  return (report.rows ?? []).map((row) => Object.fromEntries(cols.map((name, i) => [name, row[i] ?? 0])));
}

export const youtubeAdapter: ChannelAdapter = {
  channel: "youtube_organic",
  platform: PLATFORM,
  async sync(ctx: AdapterContext): Promise<AdapterResult> {
    const headers = authHeaders(ctx);
    const accountId = ctx.connection.accountId;
    const metrics: MetricInput[] = [];

    // 1. Daily channel totals. channel==MINE resolves to the channel the token belongs to.
    const dailyUrl = new URL(`${YT_ANALYTICS_BASE}/reports`);
    dailyUrl.searchParams.set("ids", "channel==MINE");
    dailyUrl.searchParams.set("startDate", ctx.startDate);
    dailyUrl.searchParams.set("endDate", ctx.endDate);
    dailyUrl.searchParams.set("metrics", "views,likes,comments,shares");
    dailyUrl.searchParams.set("dimensions", "day");
    dailyUrl.searchParams.set("sort", "day");
    const daily = await fetchJson<AnalyticsReport>(PLATFORM, dailyUrl.toString(), { headers });
    for (const r of reportRows(daily)) {
      metrics.push({
        date: String(r.day),
        channel: "youtube_organic",
        sourceType: "organic",
        accountId,
        attributionWindow: YT_CHANNEL_DAILY_WINDOW,
        currency: ctx.currency,
        impressions: Number(r.views) || 0,
        organicLikes: Number(r.likes) || 0,
        organicComments: Number(r.comments) || 0,
        organicShares: Number(r.shares) || 0,
      });
    }

    // 2. Recent uploads: uploads playlist -> video ids -> lifetime statistics + thumbnails.
    const channels = await fetchJson<{
      items?: Array<{ id: string; contentDetails?: { relatedPlaylists?: { uploads?: string } } }>;
    }>(PLATFORM, `${YT_DATA_BASE}/channels?part=contentDetails&mine=true`, { headers });
    const uploads =
      channels.items?.find((c) => c.id === accountId)?.contentDetails?.relatedPlaylists?.uploads ??
      channels.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;

    let creativesMirrored = 0;
    const raw: unknown[] = [daily, channels];
    if (uploads) {
      const playlistUrl = new URL(`${YT_DATA_BASE}/playlistItems`);
      playlistUrl.searchParams.set("part", "contentDetails");
      playlistUrl.searchParams.set("playlistId", uploads);
      playlistUrl.searchParams.set("maxResults", String(RECENT_VIDEOS));
      const playlist = await fetchJson<PlaylistItemsPage>(PLATFORM, playlistUrl.toString(), { headers });
      raw.push(playlist);
      const videoIds = (playlist.items ?? [])
        .map((i) => i.contentDetails?.videoId)
        .filter((id): id is string => Boolean(id));

      if (videoIds.length > 0) {
        const videosUrl = new URL(`${YT_DATA_BASE}/videos`);
        videosUrl.searchParams.set("part", "snippet,statistics");
        videosUrl.searchParams.set("id", videoIds.join(","));
        videosUrl.searchParams.set("maxResults", String(RECENT_VIDEOS));
        const videos = await fetchJson<VideosPage>(PLATFORM, videosUrl.toString(), { headers });
        raw.push(videos);

        const withThumb = await ctx.wdb.all<{ external_id: string }>(
          `SELECT external_id FROM creative_assets
           WHERE workspace_id = ? AND channel = ? AND source_type = 'organic' AND r2_thumb_key IS NOT NULL`,
          "youtube_organic",
        );
        const have = new Set(withThumb.map((r) => r.external_id));
        let mirrorsLeft = MAX_THUMBNAILS_PER_RUN;

        for (const v of videos.items ?? []) {
          let mirrored = { r2Key: null as string | null, phash: null as string | null };
          const thumb = bestThumb(v.snippet?.thumbnails);
          if (thumb && !have.has(v.id) && mirrorsLeft > 0) {
            mirrorsLeft--;
            mirrored = await mirrorThumbnail(ctx.wdb, ctx.storage, thumb, `yt_${v.id}`);
            if (mirrored.r2Key) creativesMirrored++;
          }
          const creativeId = await upsertCreative(ctx.wdb, {
            channel: "youtube_organic",
            sourceType: "organic",
            externalId: v.id,
            title: (v.snippet?.title || "YouTube video").slice(0, 100),
            caption: v.snippet?.description ? v.snippet.description.slice(0, 2000) : null,
            r2ThumbKey: mirrored.r2Key,
            phash: mirrored.phash,
            mediaType: "video",
            landingUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}`,
          });
          metrics.push({
            date: (v.snippet?.publishedAt || new Date().toISOString()).slice(0, 10),
            channel: "youtube_organic",
            sourceType: "organic",
            accountId,
            creativeId,
            attributionWindow: YT_VIDEO_LIFETIME_WINDOW,
            currency: ctx.currency,
            impressions: Number(v.statistics?.viewCount || 0),
            organicLikes: Number(v.statistics?.likeCount || 0),
            organicComments: Number(v.statistics?.commentCount || 0),
          });
        }
      }
    }

    await ctx.archive("youtube", raw);
    const rowsUpserted = await upsertMetrics(ctx.wdb, metrics);
    return { rowsUpserted, creativesMirrored };
  },
};
