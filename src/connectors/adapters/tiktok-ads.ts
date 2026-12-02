import { fetchJson, PlatformApiError } from "../http.ts";
import {
  type BreakdownInput,
  chunkDateRange,
  type MetricInput,
  mirrorThumbnail,
  upsertAdGroup,
  upsertBreakdowns,
  upsertCampaign,
  upsertCreative,
  upsertMetrics,
} from "../store.ts";
import type { AdapterContext, AdapterResult, ChannelAdapter } from "./types.ts";

// TikTok API for Business (Marketing API) v1.3.
export const TIKTOK_API_BASE = "https://business-api.tiktok.com/open_api/v1.3";
// fetchJson keys TikTok's HTTP-200 body error codes off this exact name.
const PLATFORM = "TikTok";
export const TIKTOK_ATTRIBUTION = "tiktok_ads_default";
// report/integrated/get caps the date span at 30 days when grouping by stat_time_day.
export const TIKTOK_MAX_SPAN_DAYS = 30;
const REPORT_PAGE_SIZE = 1000;
const ENTITY_PAGE_SIZE = 1000;
const MAX_PAGES = 50;
const MAX_THUMBNAILS_PER_RUN = 20;

interface TikTokEnvelope<T> {
  code: number;
  message?: string;
  request_id?: string;
  data?: T;
}

interface PageInfo {
  page?: number;
  page_size?: number;
  total_number?: number;
  total_page?: number;
}

interface ListData<T> {
  list?: T[];
  page_info?: PageInfo;
}

interface ReportRow {
  dimensions: Record<string, string>;
  metrics: Record<string, string>;
}

interface CampaignRow {
  campaign_id: string;
  campaign_name?: string;
  operation_status?: string;
  secondary_status?: string;
  objective_type?: string;
  budget?: number;
  budget_mode?: string;
}

interface AdGroupRow {
  adgroup_id: string;
  adgroup_name?: string;
  campaign_id?: string;
  operation_status?: string;
}

interface AdRow {
  ad_id: string;
  ad_name?: string;
  adgroup_id?: string;
  campaign_id?: string;
  operation_status?: string;
  ad_text?: string;
  video_id?: string | null;
  image_ids?: string[] | null;
  landing_page_url?: string | null;
}

interface VideoInfo {
  video_id: string;
  // Temporary URL (valid about 6 hours), so it is mirrored to R2 right away.
  video_cover_url?: string;
}

interface ImageInfo {
  image_id: string;
  image_url?: string;
}

function url(path: string, params: Record<string, unknown>): string {
  const u = new URL(`${TIKTOK_API_BASE}/${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    u.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  return u.toString();
}

export async function tiktokGet<T>(path: string, params: Record<string, unknown>, accessToken: string): Promise<T> {
  const body = await fetchJson<TikTokEnvelope<T>>(PLATFORM, url(path, params), {
    headers: { "Access-Token": accessToken },
  });
  return (body.data ?? {}) as T;
}

// Follows page/page_size pagination until page_info.total_page is reached.
async function tiktokGetAll<T>(
  path: string,
  params: Record<string, unknown>,
  accessToken: string,
  pageSize: number,
  raw?: unknown[],
): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await tiktokGet<ListData<T>>(path, { ...params, page, page_size: pageSize }, accessToken);
    raw?.push(data);
    out.push(...(data.list ?? []));
    const totalPage = data.page_info?.total_page ?? 1;
    if (page >= totalPage || (data.list ?? []).length === 0) break;
  }
  return out;
}

const n = (v: string | number | undefined): number => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

export function accountCurrency(ctx: AdapterContext): string {
  const c = ctx.connection.metadata.currency;
  return typeof c === "string" && c.length === 3 ? c : ctx.currency;
}

export const REPORT_METRICS = [
  "campaign_id",
  "campaign_name",
  "adgroup_id",
  "adgroup_name",
  "ad_name",
  "spend",
  "impressions",
  "reach",
  "clicks",
  "frequency",
  "conversion",
  "total_complete_payment_rate",
  "video_watched_2s",
  "video_views_p100",
];

// Website funnel events, requested in a separate report so an unsupported name can never
// break the main sync (TikTok rejects a whole report over one unknown metric). Names
// accepted by the account are remembered on the connection.
export const TIKTOK_FUNNEL_METRICS: Record<string, "purchases" | "checkouts" | "addToCart"> = {
  complete_payment: "purchases",
  initiate_checkout: "checkouts",
  web_event_add_to_cart: "addToCart",
};

async function fetchTikTokFunnel(
  ctx: AdapterContext,
  token: string,
  advertiserId: string,
  range: { start: string; end: string },
  names: string[],
): Promise<ReportRow[]> {
  return tiktokGetAll<ReportRow>(
    "report/integrated/get/",
    {
      advertiser_id: advertiserId,
      service_type: "AUCTION",
      report_type: "BASIC",
      data_level: "AUCTION_AD",
      dimensions: ["ad_id", "stat_time_day"],
      metrics: names,
      start_date: range.start,
      end_date: range.end,
    },
    token,
    REPORT_PAGE_SIZE,
  );
}

// Returns the funnel names this advertiser accepts, probing one at a time the first time.
async function acceptedFunnelMetrics(
  ctx: AdapterContext,
  token: string,
  advertiserId: string,
  probeRange: { start: string; end: string },
): Promise<string[]> {
  const saved = ctx.connection.metadata.tiktokFunnelMetrics;
  if (Array.isArray(saved)) return saved.filter((n): n is string => typeof n === "string" && n in TIKTOK_FUNNEL_METRICS);
  const accepted: string[] = [];
  for (const name of Object.keys(TIKTOK_FUNNEL_METRICS)) {
    try {
      await fetchTikTokFunnel(ctx, token, advertiserId, probeRange, [name]);
      accepted.push(name);
    } catch (err) {
      if (!(err instanceof PlatformApiError)) throw err;
    }
  }
  ctx.connection.metadata = { ...ctx.connection.metadata, tiktokFunnelMetrics: accepted };
  await ctx.wdb.updateById("connections", ctx.connection.id, { metadata_json: JSON.stringify(ctx.connection.metadata) });
  return accepted;
}

export const tiktokAdsAdapter: ChannelAdapter = {
  channel: "tiktok_ads",
  platform: PLATFORM,
  async sync(ctx: AdapterContext): Promise<AdapterResult> {
    const token = ctx.credentials.accessToken;
    const advertiserId = ctx.connection.accountId;
    const currency = accountCurrency(ctx);
    const cache = new Map<string, string>();

    // 1. Entity catalogs: names and statuses for campaigns, ad groups and ads.
    const campaigns = await tiktokGetAll<CampaignRow>(
      "campaign/get/",
      {
        advertiser_id: advertiserId,
        fields: ["campaign_id", "campaign_name", "operation_status", "secondary_status", "objective_type", "budget", "budget_mode"],
      },
      token,
      ENTITY_PAGE_SIZE,
    );
    const campaignById = new Map(campaigns.map((c) => [c.campaign_id, c]));
    for (const c of campaigns) {
      await upsertCampaign(
        ctx.wdb,
        {
          channel: "tiktok_ads",
          accountId: advertiserId,
          externalId: c.campaign_id,
          name: c.campaign_name || c.campaign_id,
          currency,
          status: c.secondary_status || c.operation_status,
          objective: c.objective_type ?? null,
          dailyBudget: c.budget_mode === "BUDGET_MODE_DAY" && c.budget ? Number(c.budget) : null,
        },
        cache,
      );
    }
    const adgroups = await tiktokGetAll<AdGroupRow>(
      "adgroup/get/",
      { advertiser_id: advertiserId, fields: ["adgroup_id", "adgroup_name", "campaign_id", "operation_status"] },
      token,
      ENTITY_PAGE_SIZE,
    );
    const adgroupById = new Map(adgroups.map((a) => [a.adgroup_id, a]));
    const ads = await tiktokGetAll<AdRow>(
      "ad/get/",
      {
        advertiser_id: advertiserId,
        fields: ["ad_id", "ad_name", "adgroup_id", "campaign_id", "operation_status", "ad_text", "video_id", "image_ids", "landing_page_url"],
      },
      token,
      ENTITY_PAGE_SIZE,
    );
    const adById = new Map(ads.map((a) => [a.ad_id, a]));

    // 2. Ad-level daily report, chunked to TikTok's max span and fully paginated.
    const metrics: MetricInput[] = [];
    const byKey = new Map<string, MetricInput>(); // "adId|date" -> row, for the funnel merge
    const raw: unknown[] = [];
    const reportedAdIds = new Set<string>();
    for (const range of chunkDateRange(ctx.startDate, ctx.endDate, TIKTOK_MAX_SPAN_DAYS)) {
      const rows = await tiktokGetAll<ReportRow>(
        "report/integrated/get/",
        {
          advertiser_id: advertiserId,
          service_type: "AUCTION",
          report_type: "BASIC",
          data_level: "AUCTION_AD",
          dimensions: ["ad_id", "stat_time_day"],
          metrics: REPORT_METRICS,
          start_date: range.start,
          end_date: range.end,
        },
        token,
        REPORT_PAGE_SIZE,
        raw,
      );
      for (const row of rows) {
        const adId = row.dimensions.ad_id;
        const date = (row.dimensions.stat_time_day || "").slice(0, 10);
        if (!adId || !date) continue;
        const m = row.metrics;
        const ad = adById.get(adId);
        const extCmp = m.campaign_id || ad?.campaign_id || "unknown";
        const extAdg = m.adgroup_id || ad?.adgroup_id;
        const campaignId = await upsertCampaign(
          ctx.wdb,
          {
            channel: "tiktok_ads",
            accountId: advertiserId,
            externalId: extCmp,
            name: m.campaign_name || campaignById.get(extCmp)?.campaign_name || extCmp,
            currency,
          },
          cache,
        );
        const adGroupId = extAdg
          ? await upsertAdGroup(
              ctx.wdb,
              {
                channel: "tiktok_ads",
                campaignId,
                externalId: extAdg,
                name: m.adgroup_name || adgroupById.get(extAdg)?.adgroup_name || extAdg,
                status: adgroupById.get(extAdg)?.operation_status,
              },
              cache,
            )
          : null;
        reportedAdIds.add(adId);
        const creativeId = await upsertCreative(
          ctx.wdb,
          {
            channel: "tiktok_ads",
            sourceType: "paid",
            externalId: adId,
            title: m.ad_name || ad?.ad_name || adId,
            caption: ad?.ad_text ?? null,
            mediaType: ad?.video_id ? "video" : ad?.image_ids?.length ? "image" : "video",
            landingUrl: ad?.landing_page_url ?? null,
          },
          cache,
        );
        metrics.push({
          date,
          channel: "tiktok_ads",
          sourceType: "paid",
          accountId: advertiserId,
          campaignId,
          adGroupId,
          creativeId,
          attributionWindow: TIKTOK_ATTRIBUTION,
          currency,
          spend: n(m.spend),
          impressions: n(m.impressions),
          reach: n(m.reach),
          clicks: n(m.clicks),
          // TikTok "clicks" are clicks to the ad's destination.
          linkClicks: n(m.clicks),
          frequency: n(m.frequency),
          video3sViews: n(m.video_watched_2s),
          videoThruplays: n(m.video_views_p100),
          conversions: n(m.conversion),
          revenue: n(m.total_complete_payment_rate),
        });
        byKey.set(`${adId}|${date}`, metrics[metrics.length - 1]!);
      }
    }
    // 2b. Website funnel events, merged onto the rows above by ad and day.
    const ranges = chunkDateRange(ctx.startDate, ctx.endDate, TIKTOK_MAX_SPAN_DAYS);
    if (metrics.length > 0 && ranges.length > 0) {
      const names = await acceptedFunnelMetrics(ctx, token, advertiserId, ranges[ranges.length - 1]!);
      if (names.length > 0) {
        for (const range of ranges) {
          let rows: ReportRow[] = [];
          try {
            rows = await fetchTikTokFunnel(ctx, token, advertiserId, range, names);
          } catch (err) {
            if (!(err instanceof PlatformApiError)) throw err;
            continue;
          }
          for (const r of rows) {
            const target = byKey.get(`${r.dimensions.ad_id}|${(r.dimensions.stat_time_day || "").slice(0, 10)}`);
            if (!target) continue;
            for (const name of names) {
              const field = TIKTOK_FUNNEL_METRICS[name]!;
              target[field] = (target[field] ?? 0) + n(r.metrics[name]);
            }
          }
        }
      }
    }
    const rowsUpserted = await upsertMetrics(ctx.wdb, metrics);
    await ctx.archive("report", raw);

    // 3. Thumbnails: video covers (or the first image) for reported ads without one yet.
    let creativesMirrored = 0;
    if (reportedAdIds.size > 0) {
      const withThumb = await ctx.wdb.all<{ external_id: string }>(
        `SELECT external_id FROM creative_assets
         WHERE workspace_id = ? AND channel = ? AND source_type = 'paid' AND r2_thumb_key IS NOT NULL`,
        "tiktok_ads",
      );
      const have = new Set(withThumb.map((r) => r.external_id));
      const missing = [...reportedAdIds]
        .filter((id) => !have.has(id))
        .map((id) => adById.get(id))
        .filter((a): a is AdRow => Boolean(a && (a.video_id || a.image_ids?.length)))
        .slice(0, MAX_THUMBNAILS_PER_RUN);

      const videoIds = [...new Set(missing.map((a) => a.video_id).filter((v): v is string => Boolean(v)))];
      const imageIds = [
        ...new Set(missing.filter((a) => !a.video_id).map((a) => a.image_ids?.[0]).filter((v): v is string => Boolean(v))),
      ];
      const coverByVideo = new Map<string, string>();
      const urlByImage = new Map<string, string>();
      if (videoIds.length > 0) {
        const data = await tiktokGet<{ list?: VideoInfo[] }>(
          "file/video/ad/info/",
          { advertiser_id: advertiserId, video_ids: videoIds },
          token,
        );
        for (const v of data.list ?? []) {
          if (v.video_cover_url) coverByVideo.set(v.video_id, v.video_cover_url);
        }
      }
      if (imageIds.length > 0) {
        const data = await tiktokGet<{ list?: ImageInfo[] }>(
          "file/image/ad/info/",
          { advertiser_id: advertiserId, image_ids: imageIds },
          token,
        );
        for (const i of data.list ?? []) if (i.image_url) urlByImage.set(i.image_id, i.image_url);
      }
      for (const ad of missing) {
        const src = ad.video_id ? coverByVideo.get(ad.video_id) : urlByImage.get(ad.image_ids?.[0] ?? "");
        const mirrored = await mirrorThumbnail(ctx.wdb, ctx.storage, src, `tiktok_${ad.ad_id}`);
        if (!mirrored.r2Key) continue;
        creativesMirrored++;
        await upsertCreative(ctx.wdb, {
          channel: "tiktok_ads",
          sourceType: "paid",
          externalId: ad.ad_id,
          title: ad.ad_name || ad.ad_id,
          r2ThumbKey: mirrored.r2Key,
          phash: mirrored.phash,
          mediaType: ad.video_id ? "video" : "image",
        });
      }
    }

    // 4. Audience breakdowns (age/gender and country) at advertiser level.
    const breakdowns: BreakdownInput[] = [];
    const specs: Array<{ dims: string[]; type: BreakdownInput["dimensionType"]; value: (d: Record<string, string>) => string }> = [
      { dims: ["age", "gender", "stat_time_day"], type: "age_gender", value: (d) => `${d.age ?? "unknown"} / ${d.gender ?? "unknown"}` },
      {
        dims: ["country_code", "stat_time_day"],
        type: "geo",
        value: (d) => (!d.country_code || d.country_code === "None" ? "unknown" : d.country_code),
      },
    ];
    for (const range of chunkDateRange(ctx.startDate, ctx.endDate, TIKTOK_MAX_SPAN_DAYS)) {
      for (const spec of specs) {
        const rows = await tiktokGetAll<ReportRow>(
          "report/integrated/get/",
          {
            advertiser_id: advertiserId,
            service_type: "AUCTION",
            report_type: "AUDIENCE",
            data_level: "AUCTION_ADVERTISER",
            dimensions: spec.dims,
            metrics: ["spend", "impressions", "clicks", "conversion"],
            start_date: range.start,
            end_date: range.end,
          },
          token,
          REPORT_PAGE_SIZE,
        );
        for (const r of rows) {
          const date = (r.dimensions.stat_time_day || "").slice(0, 10);
          if (!date) continue;
          breakdowns.push({
            date,
            channel: "tiktok_ads",
            accountId: advertiserId,
            dimensionType: spec.type,
            dimensionValue: spec.value(r.dimensions),
            spend: n(r.metrics.spend),
            impressions: n(r.metrics.impressions),
            clicks: n(r.metrics.clicks),
            conversions: n(r.metrics.conversion),
          });
        }
      }
    }
    const breakdownsUpserted = await upsertBreakdowns(ctx.wdb, breakdowns);

    return { rowsUpserted, creativesMirrored, breakdownsUpserted };
  },
};
