import { PlatformApiError } from "../http.ts";
import { type MetricInput, mirrorThumbnail, upsertCreative, upsertMetrics } from "../store.ts";
import { META_GRAPH_BASE, metaGetAll } from "./meta-graph.ts";
import type { AdapterContext, AdapterResult, ChannelAdapter } from "./types.ts";

const MAX_THUMBNAILS_PER_RUN = 20;
// Organic post metrics are lifetime totals, stored on the post's publish date and
// refreshed in place on every sync for the most recent posts.
const ORGANIC_WINDOW = "lifetime_to_date";

interface IgMedia {
  id: string;
  caption?: string;
  media_type?: string;
  media_product_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp?: string;
  like_count?: number;
  comments_count?: number;
  insights?: { data?: Array<{ name: string; values?: Array<{ value: number }>; total_value?: { value: number } }> };
}

function insightValue(m: IgMedia, name: string): number {
  const hit = m.insights?.data?.find((d) => d.name === name);
  if (!hit) return 0;
  return Number(hit.total_value?.value ?? hit.values?.[0]?.value ?? 0) || 0;
}

async function existingThumbs(ctx: AdapterContext, channel: string): Promise<Set<string>> {
  const rows = await ctx.wdb.all<{ external_id: string }>(
    `SELECT external_id FROM creative_assets
     WHERE workspace_id = ? AND channel = ? AND source_type = 'organic' AND r2_thumb_key IS NOT NULL`,
    channel,
  );
  return new Set(rows.map((r) => r.external_id));
}

export const instagramOrganicAdapter: ChannelAdapter = {
  channel: "instagram_organic",
  platform: "Instagram",
  async sync(ctx: AdapterContext): Promise<AdapterResult> {
    const token = ctx.credentials.accessToken;
    const baseFields =
      "id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count";
    let media: IgMedia[];
    let raw: unknown;
    try {
      // Insights via field expansion keeps this to one request per page.
      const res = await metaGetAll<IgMedia>(
        `${META_GRAPH_BASE}/${ctx.connection.accountId}/media?fields=${baseFields},insights.metric(reach,saved,shares,views)&limit=50`,
        token,
        2,
      );
      media = res.rows;
      raw = res.pages;
    } catch (err) {
      // Some media types reject one of the metrics; fall back to counts only.
      if (!(err instanceof PlatformApiError)) throw err;
      const res = await metaGetAll<IgMedia>(
        `${META_GRAPH_BASE}/${ctx.connection.accountId}/media?fields=${baseFields}&limit=50`,
        token,
        2,
      );
      media = res.rows;
      raw = res.pages;
    }
    await ctx.archive("media", raw);

    const have = await existingThumbs(ctx, "instagram_organic");
    let mirrorsLeft = MAX_THUMBNAILS_PER_RUN;
    let creativesMirrored = 0;
    const metrics: MetricInput[] = [];

    for (const post of media) {
      let mirrored = { r2Key: null as string | null, phash: null as string | null };
      if (!have.has(post.id) && mirrorsLeft > 0) {
        mirrorsLeft--;
        mirrored = await mirrorThumbnail(ctx.wdb, ctx.storage, post.thumbnail_url || post.media_url, `ig_${post.id}`);
        if (mirrored.r2Key) creativesMirrored++;
      }
      const isVideo = (post.media_type || "").toUpperCase() === "VIDEO" || post.media_product_type === "REELS";
      const creativeId = await upsertCreative(ctx.wdb, {
        channel: "instagram_organic",
        sourceType: "organic",
        externalId: post.id,
        title: (post.caption || "Instagram post").slice(0, 100),
        caption: post.caption ?? null,
        r2ThumbKey: mirrored.r2Key,
        phash: mirrored.phash,
        mediaType: isVideo ? "video" : (post.media_type || "").toUpperCase() === "CAROUSEL_ALBUM" ? "carousel" : "image",
        landingUrl: post.permalink ?? null,
      });
      metrics.push({
        date: (post.timestamp || new Date().toISOString()).slice(0, 10),
        channel: "instagram_organic",
        sourceType: "organic",
        accountId: ctx.connection.accountId,
        creativeId,
        attributionWindow: ORGANIC_WINDOW,
        currency: ctx.currency,
        impressions: insightValue(post, "views"),
        reach: insightValue(post, "reach"),
        organicLikes: post.like_count ?? 0,
        organicComments: post.comments_count ?? 0,
        organicShares: insightValue(post, "shares"),
        organicSaves: insightValue(post, "saved"),
      });
    }
    const rowsUpserted = await upsertMetrics(ctx.wdb, metrics);
    return { rowsUpserted, creativesMirrored };
  },
};

interface FbPost {
  id: string;
  message?: string;
  created_time?: string;
  full_picture?: string;
  permalink_url?: string;
  shares?: { count?: number };
  reactions?: { summary?: { total_count?: number } };
  comments?: { summary?: { total_count?: number } };
}

export const facebookOrganicAdapter: ChannelAdapter = {
  channel: "facebook_organic",
  platform: "Facebook",
  async sync(ctx: AdapterContext): Promise<AdapterResult> {
    // Page connections store the Page access token (not the user token) as accessToken.
    const token = ctx.credentials.accessToken;
    const fields =
      "id,message,created_time,full_picture,permalink_url,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)";
    const { rows: posts, pages } = await metaGetAll<FbPost>(
      `${META_GRAPH_BASE}/${ctx.connection.accountId}/posts?fields=${fields}&limit=50`,
      token,
      2,
    );
    await ctx.archive("posts", pages);

    const have = await existingThumbs(ctx, "facebook_organic");
    let mirrorsLeft = MAX_THUMBNAILS_PER_RUN;
    let creativesMirrored = 0;
    const metrics: MetricInput[] = [];
    for (const post of posts) {
      let mirrored = { r2Key: null as string | null, phash: null as string | null };
      if (post.full_picture && !have.has(post.id) && mirrorsLeft > 0) {
        mirrorsLeft--;
        mirrored = await mirrorThumbnail(ctx.wdb, ctx.storage, post.full_picture, `fb_${post.id}`);
        if (mirrored.r2Key) creativesMirrored++;
      }
      const creativeId = await upsertCreative(ctx.wdb, {
        channel: "facebook_organic",
        sourceType: "organic",
        externalId: post.id,
        title: (post.message || "Facebook post").slice(0, 100),
        caption: post.message ?? null,
        r2ThumbKey: mirrored.r2Key,
        phash: mirrored.phash,
        mediaType: post.full_picture ? "image" : "text",
        landingUrl: post.permalink_url ?? null,
      });
      metrics.push({
        date: (post.created_time || new Date().toISOString()).slice(0, 10),
        channel: "facebook_organic",
        sourceType: "organic",
        accountId: ctx.connection.accountId,
        creativeId,
        attributionWindow: ORGANIC_WINDOW,
        currency: ctx.currency,
        organicLikes: post.reactions?.summary?.total_count ?? 0,
        organicComments: post.comments?.summary?.total_count ?? 0,
        organicShares: post.shares?.count ?? 0,
      });
    }
    const rowsUpserted = await upsertMetrics(ctx.wdb, metrics);
    return { rowsUpserted, creativesMirrored };
  },
};
