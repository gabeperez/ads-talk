import type { EnvelopeVault } from "../core/crypto.ts";
import type {
  CreativeMediaItem,
  CreativeMediaResponse,
  MetaPreviewFormat,
} from "../core/creative-media-types.ts";
import type { ChannelId, EnvBindings } from "../core/types.ts";
import type { WorkspaceDB } from "../core/workspace-db.ts";
import { googleAdsHeaders, googleAdsSearchStream, normalizeCustomerId } from "./adapters/google-ads.ts";
import { META_GRAPH_BASE } from "./adapters/meta-graph.ts";
import { tiktokGet } from "./adapters/tiktok-ads.ts";
import { loadFreshCredentials } from "./credentials.ts";
import { fetchJson, PlatformAuthError } from "./http.ts";

// Platform CDN links expire (Meta and TikTok within hours), so responses are only cached
// briefly in memory and never written to the database.
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 500;
const cache = new Map<string, { at: number; value: CreativeMediaResponse }>();

export function clearCreativeMediaCache(): void {
  cache.clear();
}

const EXPIRES_HINT = "Temporary platform link; reopen the ad if it stops playing.";

// ---------------------------------------------------------------------------
// Meta ads
// ---------------------------------------------------------------------------

export const META_PREVIEW_FORMATS: Array<{ format: MetaPreviewFormat; label: string; aspect: "feed" | "vertical" }> = [
  { format: "INSTAGRAM_STANDARD", label: "Instagram feed", aspect: "feed" },
  { format: "INSTAGRAM_STORY", label: "Stories", aspect: "vertical" },
  { format: "INSTAGRAM_REELS", label: "Reels", aspect: "vertical" },
  { format: "MOBILE_FEED_STANDARD", label: "Facebook feed", aspect: "feed" },
  { format: "DESKTOP_FEED_STANDARD", label: "Facebook desktop", aspect: "feed" },
];

const PREVIEW_HOSTS = new Set(["www.facebook.com", "business.facebook.com"]);

// Meta returns each preview as an HTML snippet holding one iframe. Only https iframes
// served by Facebook itself are accepted, so a malformed body can never inject a frame
// pointing anywhere else.
export function parsePreviewIframeSrc(body: string | undefined | null): string | null {
  if (!body) return null;
  const m = /<iframe\b[^>]*\bsrc\s*=\s*(["'])(.*?)\1/i.exec(body);
  if (!m?.[2]) return null;
  const raw = m[2]
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;/g, "'")
    .trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !PREVIEW_HOSTS.has(url.hostname)) return null;
  return url.toString();
}

interface MetaCreative {
  object_type?: string;
  video_id?: string;
  image_url?: string;
  thumbnail_url?: string;
  instagram_permalink_url?: string;
  effective_instagram_media_id?: string;
  effective_object_story_id?: string;
  object_story_spec?: {
    video_data?: { video_id?: string; image_url?: string };
    link_data?: { picture?: string; child_attachments?: Array<{ picture?: string; image_hash?: string; video_id?: string }> };
    photo_data?: { url?: string };
  };
  asset_feed_spec?: { videos?: Array<{ video_id?: string; thumbnail_url?: string }>; images?: Array<{ url?: string }> };
}

interface IgMedia {
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  children?: { data?: Array<{ media_type?: string; media_url?: string; thumbnail_url?: string }> };
}

const metaGet = <T>(path: string, token: string) =>
  fetchJson<T>("Meta", `${META_GRAPH_BASE}/${path}`, { headers: { Authorization: `Bearer ${token}` } });

function igToMedia(m: IgMedia): Pick<CreativeMediaResponse, "kind" | "video" | "images" | "items" | "permalink"> | null {
  const type = (m.media_type || "").toUpperCase();
  if (type === "CAROUSEL_ALBUM") {
    const items: CreativeMediaItem[] = (m.children?.data ?? [])
      .filter((c) => c.media_url)
      .map((c) =>
        (c.media_type || "").toUpperCase() === "VIDEO"
          ? { type: "video", url: c.media_url!, posterUrl: c.thumbnail_url ?? null }
          : { type: "image", url: c.media_url! },
      );
    if (items.length > 0) return { kind: "carousel", items, permalink: m.permalink ?? null };
  }
  if ((type === "VIDEO" || type === "REELS") && m.media_url) {
    return {
      kind: "video",
      video: { url: m.media_url, posterUrl: m.thumbnail_url ?? null, expiresHint: EXPIRES_HINT },
      permalink: m.permalink ?? null,
    };
  }
  if (m.media_url) return { kind: "image", images: [{ url: m.media_url }], permalink: m.permalink ?? null };
  return null;
}

export async function resolveMetaAdMedia(adId: string, token: string): Promise<Omit<CreativeMediaResponse, "creativeId">> {
  const ad = await metaGet<{ creative?: MetaCreative }>(
    `${encodeURIComponent(adId)}?fields=creative{object_type,video_id,image_url,thumbnail_url,instagram_permalink_url,effective_instagram_media_id,effective_object_story_id,asset_feed_spec,object_story_spec}`,
    token,
  );
  const cr = ad.creative ?? {};

  const previewResults = await Promise.all(
    META_PREVIEW_FORMATS.map(async (p) => {
      try {
        const res = await metaGet<{ data?: Array<{ body?: string }> }>(
          `${encodeURIComponent(adId)}/previews?ad_format=${p.format}`,
          token,
        );
        const src = parsePreviewIframeSrc(res.data?.[0]?.body);
        return src ? { format: p.format, label: p.label, iframeSrc: src, aspect: p.aspect } : null;
      } catch (err) {
        if (err instanceof PlatformAuthError) throw err;
        return null; // Placement not available for this ad.
      }
    }),
  );
  const previews = previewResults.filter((p): p is NonNullable<typeof p> => p !== null);

  const permalink =
    cr.instagram_permalink_url ||
    (cr.effective_object_story_id ? `https://www.facebook.com/${cr.effective_object_story_id}` : null);
  const poster = cr.image_url || cr.thumbnail_url || cr.object_story_spec?.video_data?.image_url || null;
  const base = { previews, permalink };

  // 1. Direct video file when the token can read the video.
  const videoId = cr.video_id || cr.object_story_spec?.video_data?.video_id || cr.asset_feed_spec?.videos?.[0]?.video_id;
  if (videoId) {
    try {
      const v = await metaGet<{ source?: string; picture?: string }>(`${encodeURIComponent(videoId)}?fields=source,picture,length`, token);
      if (v.source) {
        return { ...base, kind: "video", video: { url: v.source, posterUrl: v.picture || poster, expiresHint: EXPIRES_HINT } };
      }
    } catch (err) {
      if (err instanceof PlatformAuthError) throw err;
    }
  }

  // 2. Boosted Instagram posts: read the post itself (needs the Instagram scopes).
  if (cr.effective_instagram_media_id) {
    try {
      const m = await metaGet<IgMedia>(
        `${encodeURIComponent(cr.effective_instagram_media_id)}?fields=media_type,media_url,thumbnail_url,permalink,children{media_type,media_url,thumbnail_url}`,
        token,
      );
      const media = igToMedia(m);
      if (media) return { ...base, ...media, permalink: media.permalink || permalink };
    } catch (err) {
      if (err instanceof PlatformAuthError) throw err;
    }
  }

  // 3. Carousel cards from the creative spec.
  const cards = cr.object_story_spec?.link_data?.child_attachments ?? [];
  const cardImages = cards.map((c) => c.picture).filter((u): u is string => Boolean(u));
  if (cardImages.length > 1) {
    return { ...base, kind: "carousel", items: cardImages.map((url) => ({ type: "image" as const, url })) };
  }

  // 4. Full-size image, if any.
  const image = cr.image_url || cr.object_story_spec?.photo_data?.url || cr.object_story_spec?.link_data?.picture;
  if (image) return { ...base, kind: "image", images: [{ url: image }] };

  if (previews.length > 0) return { ...base, kind: "none" };
  return { ...base, kind: "none", note: "Meta did not return media or previews for this ad. Showing the saved thumbnail." };
}

export async function resolveInstagramMedia(mediaId: string, token: string): Promise<Omit<CreativeMediaResponse, "creativeId">> {
  const m = await metaGet<IgMedia>(
    `${encodeURIComponent(mediaId)}?fields=media_type,media_url,thumbnail_url,permalink,children{media_type,media_url,thumbnail_url}`,
    token,
  );
  const media = igToMedia(m);
  if (media) return media;
  return { kind: "none", permalink: m.permalink ?? null, note: "Instagram did not return the media file for this post." };
}

interface FbAttachment {
  type?: string;
  url?: string;
  media?: { source?: string; image?: { src?: string; width?: number; height?: number } };
  subattachments?: { data?: FbAttachment[] };
}

export async function resolveFacebookPost(postId: string, token: string): Promise<Omit<CreativeMediaResponse, "creativeId">> {
  const p = await metaGet<{ permalink_url?: string; full_picture?: string; attachments?: { data?: FbAttachment[] } }>(
    `${encodeURIComponent(postId)}?fields=permalink_url,full_picture,attachments{type,media,url,subattachments}`,
    token,
  );
  const permalink = p.permalink_url ?? null;
  const att = p.attachments?.data?.[0];
  if (att?.media?.source) {
    return {
      kind: "video",
      video: { url: att.media.source, posterUrl: att.media.image?.src ?? p.full_picture ?? null, expiresHint: EXPIRES_HINT },
      permalink,
    };
  }
  const subs = att?.subattachments?.data ?? [];
  const items: CreativeMediaItem[] = subs
    .map((s): CreativeMediaItem | null =>
      s.media?.source
        ? { type: "video", url: s.media.source, posterUrl: s.media.image?.src ?? null }
        : s.media?.image?.src
          ? { type: "image", url: s.media.image.src, width: s.media.image.width, height: s.media.image.height }
          : null,
    )
    .filter((x): x is CreativeMediaItem => x !== null);
  if (items.length > 1) return { kind: "carousel", items, permalink };
  const img = att?.media?.image?.src || p.full_picture;
  if (img) {
    return {
      kind: "image",
      images: [{ url: img, width: att?.media?.image?.width, height: att?.media?.image?.height }],
      permalink,
    };
  }
  return { kind: "none", permalink, note: "This post has no photo or video attached." };
}

// ---------------------------------------------------------------------------
// TikTok and Google Ads
// ---------------------------------------------------------------------------

export async function resolveTikTokAd(
  advertiserId: string,
  adId: string,
  token: string,
): Promise<Omit<CreativeMediaResponse, "creativeId">> {
  const ads = await tiktokGet<{ list?: Array<{ video_id?: string; image_ids?: string[] }> }>(
    "ad/get/",
    { advertiser_id: advertiserId, filtering: { ad_ids: [adId] }, fields: ["ad_id", "video_id", "image_ids"] },
    token,
  );
  const ad = ads.list?.[0];
  if (ad?.video_id) {
    const v = await tiktokGet<{ list?: Array<{ preview_url?: string; video_cover_url?: string; width?: number; height?: number }> }>(
      "file/video/ad/info/",
      { advertiser_id: advertiserId, video_ids: [ad.video_id] },
      token,
    );
    const info = v.list?.[0];
    if (info?.preview_url) {
      return { kind: "video", video: { url: info.preview_url, posterUrl: info.video_cover_url ?? null, expiresHint: EXPIRES_HINT } };
    }
  }
  if (ad?.image_ids?.length) {
    const im = await tiktokGet<{ list?: Array<{ image_url?: string; width?: number; height?: number }> }>(
      "file/image/ad/info/",
      { advertiser_id: advertiserId, image_ids: ad.image_ids },
      token,
    );
    const images = (im.list ?? [])
      .filter((i) => i.image_url)
      .map((i) => ({ url: i.image_url!, width: i.width, height: i.height }));
    if (images.length > 1) return { kind: "carousel", items: images.map((i) => ({ type: "image" as const, ...i })) };
    if (images.length === 1) return { kind: "image", images };
  }
  return { kind: "none", note: "TikTok did not return a playable file for this ad." };
}

export async function resolveGoogleAd(params: {
  customerId: string;
  adId: string;
  accessToken: string;
  developerToken?: string | null;
  loginCustomerId?: string | null;
}): Promise<Omit<CreativeMediaResponse, "creativeId">> {
  const cid = normalizeCustomerId(params.customerId);
  const headers = googleAdsHeaders(params.accessToken, params.developerToken, params.loginCustomerId);
  if (!/^\d+$/.test(params.adId)) return { kind: "none", note: "This Google ad has no video to play." };
  const { rows } = await googleAdsSearchStream<{
    adGroupAd?: {
      ad?: {
        type?: string;
        videoAd?: { video?: { asset?: string } };
        videoResponsiveAd?: { videos?: Array<{ asset?: string }> };
      };
    };
  }>(
    cid,
    `SELECT ad_group_ad.ad.id, ad_group_ad.ad.type, ad_group_ad.ad.video_ad.video.asset, ad_group_ad.ad.video_responsive_ad.videos
FROM ad_group_ad WHERE ad_group_ad.ad.id = ${params.adId} LIMIT 1`,
    headers,
  );
  const ad = rows[0]?.adGroupAd?.ad;
  const asset = ad?.videoAd?.video?.asset || ad?.videoResponsiveAd?.videos?.[0]?.asset;
  if (asset && /^customers\/\d+\/assets\/\d+$/.test(asset)) {
    const { rows: assets } = await googleAdsSearchStream<{ asset?: { youtubeVideoAsset?: { youtubeVideoId?: string } } }>(
      cid,
      `SELECT asset.youtube_video_asset.youtube_video_id FROM asset WHERE asset.resource_name = '${asset}'`,
      headers,
    );
    const videoId = assets[0]?.asset?.youtubeVideoAsset?.youtubeVideoId;
    if (videoId && /^[\w-]{6,20}$/.test(videoId)) {
      return { kind: "embed", embed: { provider: "youtube", videoId }, permalink: `https://www.youtube.com/watch?v=${videoId}` };
    }
  }
  return { kind: "none", note: "This Google ad has no video to play. Showing the saved image." };
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

const NO_API_MEDIA: Partial<Record<string, string>> = {
  linkedin_ads: "LinkedIn does not share playable media through its API. Showing the saved thumbnail.",
  linkedin_organic: "LinkedIn does not share playable media through its API. Showing the saved thumbnail.",
};

export async function resolveCreativeMedia(params: {
  wdb: WorkspaceDB;
  vault: EnvelopeVault;
  env: EnvBindings;
  creativeId: string;
}): Promise<CreativeMediaResponse> {
  const key = `${params.wdb.workspaceId}:${params.creativeId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  const value = await resolveUncached(params);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  // Failures are not cached, so a reconnect shows media right away.
  if (value.kind !== "none" || (value.previews?.length ?? 0) > 0) cache.set(key, { at: Date.now(), value });
  return value;
}

async function resolveUncached(params: {
  wdb: WorkspaceDB;
  vault: EnvelopeVault;
  env: EnvBindings;
  creativeId: string;
}): Promise<CreativeMediaResponse> {
  const { wdb, creativeId } = params;
  const creative = await wdb.first<{ id: string; channel: ChannelId; external_id: string }>(
    `SELECT id, channel, external_id FROM creative_assets WHERE workspace_id = ? AND id = ?`,
    creativeId,
  );
  if (!creative) return { creativeId, kind: "none", note: "This creative was not found." };

  if (creative.channel === "youtube_organic") {
    return {
      creativeId,
      kind: "embed",
      embed: { provider: "youtube", videoId: creative.external_id },
      permalink: `https://www.youtube.com/watch?v=${encodeURIComponent(creative.external_id)}`,
    };
  }
  const unsupported = NO_API_MEDIA[creative.channel];
  if (unsupported) return { creativeId, kind: "none", note: unsupported };

  // The connection is the one whose account the creative's metrics belong to.
  const conn = await wdb.first<{
    id: string;
    channel: ChannelId;
    account_id: string;
    encrypted_read_credentials: string | null;
    metadata_json: string | null;
  }>(
    `SELECT c.id, c.channel, c.account_id, c.encrypted_read_credentials, c.metadata_json
     FROM connections c
     WHERE c.workspace_id = ? AND c.channel = ? AND c.account_id = (
       SELECT dm.account_id FROM daily_metrics dm
       WHERE dm.workspace_id = c.workspace_id AND dm.creative_id = ? LIMIT 1
     )`,
    creative.channel,
    creativeId,
  );
  if (!conn?.encrypted_read_credentials) {
    return {
      creativeId,
      kind: "none",
      note: "The account for this creative is not connected through a live API, so only the saved thumbnail is available.",
    };
  }

  try {
    const creds = await loadFreshCredentials({
      wdb,
      vault: params.vault,
      env: params.env,
      connectionId: conn.id,
      channel: conn.channel,
      kind: "read",
      ciphertext: conn.encrypted_read_credentials,
    });
    const token = creds.accessToken;
    let out: Omit<CreativeMediaResponse, "creativeId">;
    switch (creative.channel) {
      case "meta_ads":
        out = await resolveMetaAdMedia(creative.external_id, token);
        break;
      case "instagram_organic":
        out = await resolveInstagramMedia(creative.external_id, token);
        break;
      case "facebook_organic":
        out = await resolveFacebookPost(creative.external_id, token);
        break;
      case "tiktok_ads":
        out = await resolveTikTokAd(conn.account_id, creative.external_id, token);
        break;
      case "google_ads": {
        const meta = JSON.parse(conn.metadata_json || "{}") as { loginCustomerId?: string | null };
        out = await resolveGoogleAd({
          customerId: conn.account_id,
          adId: creative.external_id,
          accessToken: token,
          developerToken: params.env.GOOGLE_ADS_DEVELOPER_TOKEN,
          loginCustomerId: meta.loginCustomerId ?? null,
        });
        break;
      }
      default:
        out = { kind: "none", note: "Playable media is not available for this channel yet. Showing the saved thumbnail." };
    }
    return { creativeId, ...out, permalink: out.permalink ?? null };
  } catch (err) {
    if (err instanceof PlatformAuthError) {
      return {
        creativeId,
        kind: "none",
        note: "The platform rejected this account's access. Reconnect it in Settings to play its media.",
      };
    }
    return {
      creativeId,
      kind: "none",
      note: "The platform did not return media for this creative right now. Showing the saved thumbnail.",
    };
  }
}
