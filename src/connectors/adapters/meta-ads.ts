import { fetchJson } from "../http.ts";
import { needsParentName, saveParentName } from "../parent-names.ts";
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
import {
  extractMetaConversions,
  extractMetaFunnel,
  fromMetaMinorUnits,
  isMetaInsightsTooHeavy,
  META_GRAPH_BASE,
  type MetaAction,
  metaActId,
  metaAsyncInsights,
  metaGetAll,
  sumActionType,
} from "./meta-graph.ts";
import type { AdapterContext, AdapterResult, ChannelAdapter } from "./types.ts";

// Thumbnail downloads are external subrequests; cap them per run so a large account
// never exhausts the Worker's subrequest budget. Remaining ones mirror on later runs.
const MAX_THUMBNAILS_PER_RUN = 20;

interface MetaInsightRow {
  date_start: string;
  campaign_id?: string;
  campaign_name?: string;
  adset_id?: string;
  adset_name?: string;
  ad_id?: string;
  ad_name?: string;
  spend?: string;
  impressions?: string;
  reach?: string;
  clicks?: string;
  inline_link_clicks?: string;
  frequency?: string;
  actions?: MetaAction[];
  action_values?: MetaAction[];
  video_thruplay_watched_actions?: MetaAction[];
  publisher_platform?: string;
  platform_position?: string;
  age?: string;
  gender?: string;
  country?: string;
}

interface MetaCampaignRow {
  id: string;
  name: string;
  objective?: string;
  effective_status?: string;
  daily_budget?: string;
}

interface MetaAdRow {
  id: string;
  name?: string;
  effective_status?: string;
  creative?: {
    id: string;
    title?: string;
    body?: string;
    image_url?: string;
    thumbnail_url?: string;
    object_type?: string;
    video_id?: string;
    link_url?: string;
  };
}

function insightsUrl(actId: string, params: Record<string, string>): string {
  const url = new URL(`${META_GRAPH_BASE}/${actId}/insights`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

// Large accounts time out on synchronous insights queries; retry those as an async job.
async function fetchInsights(
  actId: string,
  params: Record<string, string>,
  token: string,
  maxPages = 40,
): Promise<{ rows: MetaInsightRow[]; pages: unknown[] }> {
  try {
    return await metaGetAll<MetaInsightRow>(insightsUrl(actId, params), token, maxPages);
  } catch (err) {
    if (!isMetaInsightsTooHeavy(err)) throw err;
    return metaAsyncInsights<MetaInsightRow>(actId, params, token);
  }
}

export const metaAdsAdapter: ChannelAdapter = {
  channel: "meta_ads",
  platform: "Meta",
  async sync(ctx: AdapterContext): Promise<AdapterResult> {
    const token = ctx.credentials.accessToken;
    const actId = metaActId(ctx.connection.accountId);
    const accountId = ctx.connection.accountId;
    const customTypes = Array.isArray(ctx.connection.metadata.conversionActionTypes)
      ? (ctx.connection.metadata.conversionActionTypes as string[])
      : undefined;
    const cache = new Map<string, string>();

    // Spend is reported in the ad account's currency, which can differ from the workspace's.
    let currency = typeof ctx.connection.metadata.currency === "string" ? ctx.connection.metadata.currency : "";
    if (!currency) {
      const acct = await fetchJson<{ currency?: string }>("Meta", `${META_GRAPH_BASE}/${actId}?fields=currency`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      currency = acct.currency || ctx.currency;
      ctx.connection.metadata = { ...ctx.connection.metadata, currency };
      await ctx.wdb.updateById("connections", ctx.connection.id, {
        metadata_json: JSON.stringify(ctx.connection.metadata),
      });
    }
    // The owning business name feeds brand suggestions. Optional: needs business_management.
    if (needsParentName(ctx)) {
      try {
        const acct = await fetchJson<{ business?: { name?: string } }>(
          "Meta",
          `${META_GRAPH_BASE}/${actId}?fields=business{name}`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        await saveParentName(ctx, acct.business?.name);
      } catch {
        await saveParentName(ctx, null);
      }
    }

    // 1. Campaign catalog (names, status, budgets) so paused/archived state is current.
    const campaigns = await metaGetAll<MetaCampaignRow>(
      `${META_GRAPH_BASE}/${actId}/campaigns?fields=id,name,objective,effective_status,daily_budget&limit=200`,
      token,
      10,
    );
    for (const c of campaigns.rows) {
      await upsertCampaign(
        ctx.wdb,
        {
          channel: "meta_ads",
          accountId,
          externalId: c.id,
          name: c.name,
          currency,
          status: c.effective_status,
          objective: c.objective ?? null,
          dailyBudget: c.daily_budget ? fromMetaMinorUnits(Number(c.daily_budget), currency) : null,
        },
        cache,
      );
    }

    // 2. Ad-level daily insights, chunked by week and fully paginated.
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
      "inline_link_clicks",
      "frequency",
      "actions",
      "action_values",
      "video_thruplay_watched_actions",
    ].join(",");

    const metrics: MetricInput[] = [];
    const adIds = new Set<string>();
    const raw: unknown[] = [];

    for (const range of chunkDateRange(ctx.startDate, ctx.endDate, 7)) {
      const { rows, pages } = await fetchInsights(
        actId,
        {
          level: "ad",
          time_increment: "1",
          fields,
          time_range: JSON.stringify({ since: range.start, until: range.end }),
          limit: "500",
        },
        token,
      );
      raw.push(...pages);

      for (const row of rows) {
        const extCmp = row.campaign_id || "unknown";
        const cmpId = await upsertCampaign(
          ctx.wdb,
          { channel: "meta_ads", accountId, externalId: extCmp, name: row.campaign_name || extCmp, currency },
          cache,
        );
        const adgId = row.adset_id
          ? await upsertAdGroup(
              ctx.wdb,
              { channel: "meta_ads", campaignId: cmpId, externalId: row.adset_id, name: row.adset_name || row.adset_id },
              cache,
            )
          : null;
        let creativeId: string | null = null;
        if (row.ad_id) {
          adIds.add(row.ad_id);
          creativeId = await upsertCreative(
            ctx.wdb,
            { channel: "meta_ads", sourceType: "paid", externalId: row.ad_id, title: row.ad_name || row.ad_id },
            cache,
          );
        }
        const { conversions, revenue } = extractMetaConversions(row.actions, row.action_values, customTypes);
        metrics.push({
          date: row.date_start,
          channel: "meta_ads",
          sourceType: "paid",
          accountId,
          campaignId: cmpId,
          adGroupId: adgId,
          creativeId,
          attributionWindow: "meta_account_default",
          currency,
          spend: Number(row.spend || 0),
          impressions: Number(row.impressions || 0),
          reach: Number(row.reach || 0),
          clicks: Number(row.clicks || 0),
          frequency: Number(row.frequency || 0),
          video3sViews: sumActionType(row.actions, "video_view"),
          videoThruplays: (row.video_thruplay_watched_actions ?? []).reduce((s, a) => s + (Number(a.value) || 0), 0),
          conversions,
          revenue,
          ...extractMetaFunnel(row.actions, row.inline_link_clicks),
        });
      }
    }
    const unconverted = new Set<string>();
    const fxOpts = { onUnconverted: (c: string[]) => c.forEach((x) => unconverted.add(x)) };
    const rowsUpserted = await upsertMetrics(ctx.wdb, metrics, fxOpts);
    await ctx.archive("insights", raw);

    // 3. Creative details and thumbnails for ads that do not have one mirrored yet.
    let creativesMirrored = 0;
    if (adIds.size > 0) {
      const withThumb = await ctx.wdb.all<{ external_id: string }>(
        `SELECT external_id FROM creative_assets
         WHERE workspace_id = ? AND channel = 'meta_ads' AND source_type = 'paid' AND r2_thumb_key IS NOT NULL`,
      );
      const have = new Set(withThumb.map((r) => r.external_id));
      const missing = [...adIds].filter((id) => !have.has(id)).slice(0, MAX_THUMBNAILS_PER_RUN);
      for (let i = 0; i < missing.length; i += 50) {
        const batch = missing.slice(i, i + 50);
        const url = new URL(`${META_GRAPH_BASE}/`);
        url.searchParams.set("ids", batch.join(","));
        url.searchParams.set(
          "fields",
          "name,effective_status,creative.thumbnail_width(600).thumbnail_height(600){id,title,body,image_url,thumbnail_url,object_type,video_id,link_url}",
        );
        const byId = await fetchJson<Record<string, MetaAdRow>>("Meta", url.toString(), {
          headers: { Authorization: `Bearer ${token}` },
        });
        for (const ad of Object.values(byId)) {
          const cr = ad.creative;
          const mirrored = await mirrorThumbnail(ctx.wdb, ctx.storage, cr?.image_url || cr?.thumbnail_url, `meta_${ad.id}`);
          if (mirrored.r2Key) creativesMirrored++;
          await upsertCreative(ctx.wdb, {
            channel: "meta_ads",
            sourceType: "paid",
            externalId: ad.id,
            title: ad.name || cr?.title || ad.id,
            caption: cr?.body ?? null,
            r2ThumbKey: mirrored.r2Key,
            phash: mirrored.phash,
            mediaType: cr?.video_id || cr?.object_type === "VIDEO" ? "video" : "image",
            landingUrl: cr?.link_url ?? null,
          });
        }
      }
    }

    // 4. Audience and placement breakdowns at account level.
    const breakdowns: BreakdownInput[] = [];
    const specs: Array<{ breakdowns: string; type: BreakdownInput["dimensionType"]; value: (r: MetaInsightRow) => string }> = [
      {
        breakdowns: "publisher_platform,platform_position",
        type: "placement",
        value: (r) => `${r.publisher_platform ?? "unknown"} / ${r.platform_position ?? "unknown"}`,
      },
      { breakdowns: "age,gender", type: "age_gender", value: (r) => `${r.age ?? "unknown"} / ${r.gender ?? "unknown"}` },
      { breakdowns: "country", type: "geo", value: (r) => r.country ?? "unknown" },
    ];
    for (const spec of specs) {
      const { rows } = await fetchInsights(
        actId,
        {
          level: "account",
          time_increment: "1",
          breakdowns: spec.breakdowns,
          fields: "date_start,spend,impressions,clicks,frequency,actions,action_values",
          time_range: JSON.stringify({ since: ctx.startDate, until: ctx.endDate }),
          limit: "500",
        },
        token,
        10,
      );
      for (const r of rows) {
        const { conversions, revenue } = extractMetaConversions(r.actions, r.action_values, customTypes);
        breakdowns.push({
          date: r.date_start,
          channel: "meta_ads",
          accountId,
          dimensionType: spec.type,
          dimensionValue: spec.value(r),
          spend: Number(r.spend || 0),
          impressions: Number(r.impressions || 0),
          clicks: Number(r.clicks || 0),
          frequency: Number(r.frequency || 0),
          conversions,
          revenue,
          currency,
        });
      }
    }
    const breakdownsUpserted = await upsertBreakdowns(ctx.wdb, breakdowns, fxOpts);

    const note =
      unconverted.size > 0
        ? `No exchange rate for ${[...unconverted].join(", ")}; those amounts are stored unconverted.`
        : undefined;
    return { rowsUpserted, creativesMirrored, breakdownsUpserted, note };
  },
};
