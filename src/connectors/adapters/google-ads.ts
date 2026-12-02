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

// Single source of truth for the Google Ads API version. v26 shipped 2026-10-14 and
// sunsets November 2027 (developers.google.com/google-ads/api/docs/sunset-dates).
export const GOOGLE_ADS_API_VERSION = "v26";
export const GOOGLE_ADS_BASE = `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}`;

const PLATFORM = "Google Ads";
export const GOOGLE_ADS_ATTRIBUTION = "google_ads_default";
// Days per searchStream request. One stream returns every row, so this only bounds
// the size of a single response for large accounts.
const CHUNK_DAYS = 31;
const MAX_THUMBNAILS_PER_RUN = 20;

export function normalizeCustomerId(id: string): string {
  return id.replace(/^customers\//, "").replace(/-/g, "");
}

// Developer tokens were sunset on 2026-09-09: the header is now optional and ignored,
// and access levels belong to the Google Cloud project instead. It is still sent when
// configured until Google starts rejecting it in a future major version.
export function googleAdsHeaders(
  accessToken: string,
  developerToken?: string | null,
  loginCustomerId?: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };
  if (developerToken) headers["developer-token"] = developerToken;
  if (loginCustomerId) headers["login-customer-id"] = normalizeCustomerId(loginCustomerId);
  return headers;
}

// REST searchStream returns a JSON array of batches, each with its own `results`.
type StreamBatch<T> = { results?: T[]; fieldMask?: string; requestId?: string };

export async function googleAdsSearchStream<T>(
  customerId: string,
  query: string,
  headers: Record<string, string>,
): Promise<{ rows: T[]; raw: Array<StreamBatch<T>> }> {
  const raw = await fetchJson<Array<StreamBatch<T>> | StreamBatch<T>>(
    PLATFORM,
    `${GOOGLE_ADS_BASE}/customers/${normalizeCustomerId(customerId)}/googleAds:searchStream`,
    { method: "POST", headers, body: JSON.stringify({ query }) },
  );
  const batches = Array.isArray(raw) ? raw : [raw];
  return { rows: batches.flatMap((b) => b.results ?? []), raw: batches };
}

interface Metrics {
  costMicros?: string;
  impressions?: string;
  clicks?: string;
  conversions?: number;
  conversionsValue?: number;
  videoTrueviewViews?: string;
}

interface AdRow {
  campaign?: { id?: string; name?: string; status?: string; advertisingChannelType?: string };
  adGroup?: { id?: string; name?: string; status?: string };
  adGroupAd?: {
    status?: string;
    ad?: { id?: string; name?: string; type?: string; finalUrls?: string[]; imageAd?: { imageUrl?: string } };
  };
  metrics?: Metrics;
  segments?: { date?: string };
}

interface CriterionRow {
  adGroupCriterion?: { ageRange?: { type?: string }; gender?: { type?: string } };
  geographicView?: { countryCriterionId?: string; locationType?: string };
  metrics?: Metrics;
  segments?: { date?: string };
}

const micros = (v: string | undefined): number => (Number(v) || 0) / 1_000_000;

function adMediaType(type: string | undefined): "image" | "video" | "text" {
  if (!type) return "text";
  if (type.includes("VIDEO")) return "video";
  if (type.includes("IMAGE") || type.includes("DISPLAY")) return "image";
  return "text";
}

export function accountCurrency(ctx: AdapterContext): string {
  const c = ctx.connection.metadata.currency;
  return typeof c === "string" && c.length === 3 ? c : ctx.currency;
}

// Conversion action categories mapped onto funnel steps. Categories not listed (page
// views, downloads, engagement, store visits, ...) stay in total conversions only.
const GOOGLE_CATEGORY_FIELD: Record<string, "purchases" | "leads" | "registrations" | "addToCart" | "checkouts"> = {
  PURCHASE: "purchases",
  STORE_SALE: "purchases",
  SUBSCRIBE_PAID: "purchases",
  SUBMIT_LEAD_FORM: "leads",
  IMPORTED_LEAD: "leads",
  QUALIFIED_LEAD: "leads",
  CONVERTED_LEAD: "leads",
  PHONE_CALL_LEAD: "leads",
  REQUEST_QUOTE: "leads",
  BOOK_APPOINTMENT: "leads",
  CONTACT: "leads",
  SIGNUP: "registrations",
  ADD_TO_CART: "addToCart",
  BEGIN_CHECKOUT: "checkouts",
};

interface CategoryRow {
  adGroupAd?: { ad?: { id?: string } };
  segments?: { date?: string; conversionActionCategory?: string };
  metrics?: { conversions?: number | string };
}

export const googleAdsAdapter: ChannelAdapter = {
  channel: "google_ads",
  platform: PLATFORM,
  async sync(ctx: AdapterContext): Promise<AdapterResult> {
    const devToken = ctx.env.GOOGLE_ADS_DEVELOPER_TOKEN;
    const customerId = normalizeCustomerId(ctx.connection.accountId);
    const loginCustomerId =
      typeof ctx.connection.metadata.loginCustomerId === "string" ? ctx.connection.metadata.loginCustomerId : null;
    const headers = googleAdsHeaders(ctx.credentials.accessToken, devToken, loginCustomerId);
    const currency = accountCurrency(ctx);
    const cache = new Map<string, string>();
    const metrics: MetricInput[] = [];
    const byKey = new Map<string, MetricInput>(); // "adId|date" -> row, for the funnel merge
    const raw: unknown[] = [];
    // Only IMAGE_AD ads expose a direct image URL; other formats keep no thumbnail.
    const imageByAd = new Map<string, { url: string; name: string }>();

    // 1. Ad-level daily metrics with names and statuses for campaign, ad group and ad.
    for (const range of chunkDateRange(ctx.startDate, ctx.endDate, CHUNK_DAYS)) {
      const query = `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type,
  ad_group.id, ad_group.name, ad_group.status,
  ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.ad.final_urls,
  ad_group_ad.ad.image_ad.image_url, ad_group_ad.status,
  segments.date,
  metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value,
  metrics.video_trueview_views
FROM ad_group_ad
WHERE segments.date BETWEEN '${range.start}' AND '${range.end}'`;
      const { rows, raw: batches } = await googleAdsSearchStream<AdRow>(customerId, query, headers);
      raw.push(...batches);

      for (const row of rows) {
        const date = row.segments?.date;
        if (!date) continue;
        const extCmp = row.campaign?.id || "unknown";
        const campaignId = await upsertCampaign(
          ctx.wdb,
          {
            channel: "google_ads",
            accountId: customerId,
            externalId: extCmp,
            name: row.campaign?.name || extCmp,
            currency,
            status: row.campaign?.status,
            objective: row.campaign?.advertisingChannelType ?? null,
          },
          cache,
        );
        const adGroupId = row.adGroup?.id
          ? await upsertAdGroup(
              ctx.wdb,
              {
                channel: "google_ads",
                campaignId,
                externalId: row.adGroup.id,
                name: row.adGroup.name || row.adGroup.id,
                status: row.adGroup.status,
              },
              cache,
            )
          : null;
        const ad = row.adGroupAd?.ad;
        const creativeId = ad?.id
          ? await upsertCreative(
              ctx.wdb,
              {
                channel: "google_ads",
                sourceType: "paid",
                externalId: ad.id,
                title: ad.name || `${ad.type ?? "Ad"} ${ad.id}`,
                mediaType: adMediaType(ad.type),
                landingUrl: ad.finalUrls?.[0] ?? null,
              },
              cache,
            )
          : null;
        if (ad?.id && ad.imageAd?.imageUrl) imageByAd.set(ad.id, { url: ad.imageAd.imageUrl, name: ad.name || ad.id });
        metrics.push({
          date,
          channel: "google_ads",
          sourceType: "paid",
          accountId: customerId,
          campaignId,
          adGroupId,
          creativeId,
          attributionWindow: GOOGLE_ADS_ATTRIBUTION,
          currency,
          spend: micros(row.metrics?.costMicros),
          impressions: Number(row.metrics?.impressions || 0),
          clicks: Number(row.metrics?.clicks || 0),
          videoThruplays: Number(row.metrics?.videoTrueviewViews || 0),
          conversions: Number(row.metrics?.conversions || 0),
          revenue: Number(row.metrics?.conversionsValue || 0),
          // Google ad clicks send people to the ad's final URL.
          linkClicks: Number(row.metrics?.clicks || 0),
        });
        if (ad?.id) byKey.set(`${ad.id}|${date}`, metrics[metrics.length - 1]!);
      }

      // Funnel split: conversions by conversion action category. Optional, so a failure
      // here never loses the spend rows above.
      try {
        const { rows: catRows } = await googleAdsSearchStream<CategoryRow>(
          customerId,
          `SELECT ad_group_ad.ad.id, segments.date, segments.conversion_action_category, metrics.conversions
FROM ad_group_ad
WHERE segments.date BETWEEN '${range.start}' AND '${range.end}' AND metrics.conversions > 0`,
          headers,
        );
        for (const c of catRows) {
          const field = GOOGLE_CATEGORY_FIELD[c.segments?.conversionActionCategory ?? ""];
          const target = byKey.get(`${c.adGroupAd?.ad?.id ?? ""}|${c.segments?.date ?? ""}`);
          if (!field || !target) continue;
          target[field] = (target[field] ?? 0) + Number(c.metrics?.conversions || 0);
        }
      } catch (err) {
        if (!(err instanceof PlatformApiError)) throw err;
      }
    }
    const rowsUpserted = await upsertMetrics(ctx.wdb, metrics);
    await ctx.archive("ad_group_ad", raw);

    // 2. Thumbnails for image ads that do not have one mirrored yet.
    let creativesMirrored = 0;
    if (imageByAd.size > 0) {
      const withThumb = await ctx.wdb.all<{ external_id: string }>(
        `SELECT external_id FROM creative_assets
         WHERE workspace_id = ? AND channel = ? AND source_type = 'paid' AND r2_thumb_key IS NOT NULL`,
        "google_ads",
      );
      const have = new Set(withThumb.map((r) => r.external_id));
      const missing = [...imageByAd].filter(([id]) => !have.has(id)).slice(0, MAX_THUMBNAILS_PER_RUN);
      for (const [adId, img] of missing) {
        const mirrored = await mirrorThumbnail(ctx.wdb, ctx.storage, img.url, `gads_${adId}`);
        if (!mirrored.r2Key) continue;
        creativesMirrored++;
        await upsertCreative(ctx.wdb, {
          channel: "google_ads",
          sourceType: "paid",
          externalId: adId,
          title: img.name,
          r2ThumbKey: mirrored.r2Key,
          phash: mirrored.phash,
          mediaType: "image",
        });
      }
    }

    // 3. Demographic and geographic breakdowns at account level.
    const breakdowns: BreakdownInput[] = [];
    const where = `WHERE segments.date BETWEEN '${ctx.startDate}' AND '${ctx.endDate}'`;
    const metricFields =
      "segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value";
    const age = await googleAdsSearchStream<CriterionRow>(
      customerId,
      `SELECT ad_group_criterion.age_range.type, ${metricFields} FROM age_range_view ${where}`,
      headers,
    );
    const gender = await googleAdsSearchStream<CriterionRow>(
      customerId,
      `SELECT ad_group_criterion.gender.type, ${metricFields} FROM gender_view ${where}`,
      headers,
    );
    const geo = await googleAdsSearchStream<CriterionRow>(
      customerId,
      `SELECT geographic_view.country_criterion_id, geographic_view.location_type, ${metricFields} FROM geographic_view ${where}`,
      headers,
    );
    const push = (r: CriterionRow, type: BreakdownInput["dimensionType"], value: string) => {
      if (!r.segments?.date) return;
      breakdowns.push({
        date: r.segments.date,
        channel: "google_ads",
        accountId: customerId,
        dimensionType: type,
        dimensionValue: value,
        spend: micros(r.metrics?.costMicros),
        impressions: Number(r.metrics?.impressions || 0),
        clicks: Number(r.metrics?.clicks || 0),
        conversions: Number(r.metrics?.conversions || 0),
        revenue: Number(r.metrics?.conversionsValue || 0),
      });
    };
    // Age and gender come from separate views, so each row carries one side and
    // "all" for the other rather than inventing a cross-tab Google does not report.
    for (const r of age.rows) push(r, "age_gender", `${r.adGroupCriterion?.ageRange?.type ?? "UNKNOWN"} / all`);
    for (const r of gender.rows) push(r, "age_gender", `all / ${r.adGroupCriterion?.gender?.type ?? "UNKNOWN"}`);
    // geographic_view reports both physical location and area of interest; keep physical
    // presence only so the totals are not counted twice.
    const presence = geo.rows.filter(
      (r) => !r.geographicView?.locationType || r.geographicView.locationType === "LOCATION_OF_PRESENCE",
    );
    const countryIds = [
      ...new Set(presence.map((r) => r.geographicView?.countryCriterionId).filter((id): id is string => Boolean(id))),
    ].filter((id) => /^\d+$/.test(id));
    const countryCode = new Map<string, string>();
    if (countryIds.length > 0) {
      const geoNames = await googleAdsSearchStream<{ geoTargetConstant?: { id?: string; countryCode?: string } }>(
        customerId,
        `SELECT geo_target_constant.id, geo_target_constant.country_code FROM geo_target_constant WHERE geo_target_constant.id IN (${countryIds.join(", ")})`,
        headers,
      );
      for (const g of geoNames.rows) {
        if (g.geoTargetConstant?.id && g.geoTargetConstant.countryCode) {
          countryCode.set(String(g.geoTargetConstant.id), g.geoTargetConstant.countryCode);
        }
      }
    }
    for (const r of presence) {
      const id = r.geographicView?.countryCriterionId;
      push(r, "geo", (id && countryCode.get(String(id))) || `geo:${id ?? "unknown"}`);
    }
    await ctx.archive("breakdowns", { age: age.raw, gender: gender.raw, geo: geo.raw });
    const breakdownsUpserted = await upsertBreakdowns(ctx.wdb, breakdowns);

    return { rowsUpserted, creativesMirrored, breakdownsUpserted };
  },
};
