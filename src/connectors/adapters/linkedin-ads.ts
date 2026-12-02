import { fetchJson } from "../http.ts";
import {
  chunkDateRange,
  type MetricInput,
  upsertCampaign,
  upsertCreative,
  upsertMetrics,
} from "../store.ts";
import type { AdapterContext, AdapterResult, ChannelAdapter } from "./types.ts";

// Single source of truth for the LinkedIn Marketing API version (YYYYMM). Versions are
// supported for at least one year (learn.microsoft.com/en-us/linkedin/marketing/versioning).
export const LINKEDIN_API_VERSION = "202611";
export const LINKEDIN_REST_BASE = "https://api.linkedin.com/rest";

const PLATFORM = "LinkedIn";
export const LINKEDIN_ATTRIBUTION = "linkedin_ads_default";
// adAnalytics has no pagination and caps a response at 15,000 elements, so long windows
// are split. 31 days x 1 row per creative per day stays far below that for most accounts.
const CHUNK_DAYS = 31;
const MAX_PAGES = 50;

export const ANALYTICS_FIELDS = [
  "pivotValues",
  "dateRange",
  "costInLocalCurrency",
  "impressions",
  "clicks",
  "landingPageClicks",
  "externalWebsiteConversions",
  "oneClickLeads",
  "conversionValueInLocalCurrency",
  "videoViews",
  "videoCompletions",
];

export function linkedinHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    "Linkedin-Version": LINKEDIN_API_VERSION,
    "X-Restli-Protocol-Version": "2.0.0",
  };
}

interface CursorPage<T> {
  elements?: T[];
  metadata?: { nextPageToken?: string };
}

// Follows cursor pagination (pageSize + pageToken -> metadata.nextPageToken).
export async function linkedinGetAll<T>(
  baseUrl: string,
  headers: Record<string, string>,
  pageSize: number,
): Promise<T[]> {
  const out: T[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const sep = baseUrl.includes("?") ? "&" : "?";
    let url = `${baseUrl}${sep}pageSize=${pageSize}`;
    if (pageToken) url += `&pageToken=${encodeURIComponent(pageToken)}`;
    const page = await fetchJson<CursorPage<T>>(PLATFORM, url, { headers });
    out.push(...(page.elements ?? []));
    pageToken = page.metadata?.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

// Rest.li 2.0 date object: (year:2026,month:11,day:1). Months and days are not padded.
function restliDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `(year:${y},month:${m},day:${d})`;
}

// Builds the adAnalytics URL by hand: Rest.li structures keep (),: unencoded while the
// URN inside List() must have its colons encoded.
export function adAnalyticsUrl(accountId: string, start: string, end: string): string {
  const accountUrn = encodeURIComponent(`urn:li:sponsoredAccount:${accountId}`);
  return (
    `${LINKEDIN_REST_BASE}/adAnalytics?q=analytics&pivot=CREATIVE&timeGranularity=DAILY` +
    `&dateRange=(start:${restliDate(start)},end:${restliDate(end)})` +
    `&accounts=List(${accountUrn})` +
    `&fields=${ANALYTICS_FIELDS.join(",")}`
  );
}

const urnId = (urn: string | number | undefined): string => String(urn ?? "").split(":").pop() || "";
const pad = (n: number | undefined): string => String(n ?? 0).padStart(2, "0");

interface AnalyticsElement {
  pivotValues?: string[];
  dateRange?: { start?: { year?: number; month?: number; day?: number } };
  costInLocalCurrency?: string;
  impressions?: number;
  clicks?: number;
  landingPageClicks?: number;
  externalWebsiteConversions?: number;
  oneClickLeads?: number;
  conversionValueInLocalCurrency?: string;
  videoViews?: number;
  videoCompletions?: number;
}

interface CampaignEl {
  id: number | string;
  name?: string;
  status?: string;
  objectiveType?: string;
  dailyBudget?: { amount?: string; currencyCode?: string };
}

interface CreativeEl {
  id: string; // urn:li:sponsoredCreative:123
  name?: string;
  campaign?: string; // urn:li:sponsoredCampaign:456
  intendedStatus?: string;
}

export function accountCurrency(ctx: AdapterContext): string {
  const c = ctx.connection.metadata.currency;
  return typeof c === "string" && c.length === 3 ? c : ctx.currency;
}

export const linkedinAdsAdapter: ChannelAdapter = {
  channel: "linkedin_ads",
  platform: PLATFORM,
  async sync(ctx: AdapterContext): Promise<AdapterResult> {
    const headers = linkedinHeaders(ctx.credentials.accessToken);
    const accountId = urnId(ctx.connection.accountId);
    const currency = accountCurrency(ctx);
    const cache = new Map<string, string>();

    // 1. Campaign and creative catalogs (names, statuses, creative -> campaign mapping).
    const campaigns = await linkedinGetAll<CampaignEl>(
      `${LINKEDIN_REST_BASE}/adAccounts/${accountId}/adCampaigns?q=search`,
      headers,
      1000,
    );
    const campaignName = new Map<string, string>();
    for (const c of campaigns) {
      const id = urnId(c.id);
      campaignName.set(id, c.name || id);
      await upsertCampaign(
        ctx.wdb,
        {
          channel: "linkedin_ads",
          accountId,
          externalId: id,
          name: c.name || id,
          currency,
          status: c.status,
          objective: c.objectiveType ?? null,
          dailyBudget: c.dailyBudget?.amount ? Number(c.dailyBudget.amount) : null,
        },
        cache,
      );
    }
    const creatives = await linkedinGetAll<CreativeEl>(
      `${LINKEDIN_REST_BASE}/adAccounts/${accountId}/creatives?q=criteria`,
      { ...headers, "X-RestLi-Method": "FINDER" },
      100,
    );
    const creativeById = new Map(creatives.map((c) => [urnId(c.id), c]));

    // 2. Creative-level daily analytics.
    const metrics: MetricInput[] = [];
    const raw: unknown[] = [];
    for (const range of chunkDateRange(ctx.startDate, ctx.endDate, CHUNK_DAYS)) {
      const page = await fetchJson<{ elements?: AnalyticsElement[] }>(
        PLATFORM,
        adAnalyticsUrl(accountId, range.start, range.end),
        { headers },
      );
      raw.push(page);
      for (const el of page.elements ?? []) {
        const start = el.dateRange?.start;
        if (!start?.year) continue;
        const date = `${start.year}-${pad(start.month)}-${pad(start.day)}`;
        const creativeExt = urnId(el.pivotValues?.[0]);
        const creative = creativeById.get(creativeExt);
        const campaignExt = creative?.campaign ? urnId(creative.campaign) : "unknown";
        const campaignId = await upsertCampaign(
          ctx.wdb,
          {
            channel: "linkedin_ads",
            accountId,
            externalId: campaignExt,
            name: campaignName.get(campaignExt) || campaignExt,
            currency,
          },
          cache,
        );
        const creativeId = creativeExt
          ? await upsertCreative(
              ctx.wdb,
              {
                channel: "linkedin_ads",
                sourceType: "paid",
                externalId: creativeExt,
                title: creative?.name || `Creative ${creativeExt}`,
                mediaType: (el.videoViews ?? 0) > 0 ? "video" : "image",
              },
              cache,
            )
          : null;
        metrics.push({
          date,
          channel: "linkedin_ads",
          sourceType: "paid",
          accountId,
          campaignId,
          creativeId,
          attributionWindow: LINKEDIN_ATTRIBUTION,
          currency,
          spend: Number(el.costInLocalCurrency || 0),
          impressions: Number(el.impressions || 0),
          clicks: Number(el.clicks || 0),
          video3sViews: Number(el.videoViews || 0),
          videoThruplays: Number(el.videoCompletions || 0),
          conversions: Number(el.externalWebsiteConversions || 0) + Number(el.oneClickLeads || 0),
          revenue: Number(el.conversionValueInLocalCurrency || 0),
          linkClicks: Number(el.landingPageClicks || 0),
          leads: Number(el.oneClickLeads || 0),
        });
      }
    }
    await ctx.archive("ad_analytics", raw);
    const rowsUpserted = await upsertMetrics(ctx.wdb, metrics);
    return { rowsUpserted, creativesMirrored: 0 };
  },
};
