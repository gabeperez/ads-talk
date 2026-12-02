import type { ChannelId } from "../../core/types.ts";
import { fetchJson } from "../http.ts";
import { type MetricInput, upsertCampaign, upsertMetrics } from "../store.ts";
import type { AdapterContext, AdapterResult, ChannelAdapter } from "./types.ts";

function mapSource(source: string): ChannelId | "windsor" {
  const s = source.toLowerCase();
  if (s.includes("facebook") || s.includes("meta")) return "meta_ads";
  if (s.includes("tiktok")) return "tiktok_ads";
  if (s.includes("linkedin")) return "linkedin_ads";
  if (s.includes("twitter") || s === "x" || s.includes("x_ads")) return "x_ads";
  if (s.includes("google")) return "google_ads";
  return "windsor";
}

export const windsorAdapter: ChannelAdapter = {
  channel: "windsor",
  platform: "Windsor.ai",
  async sync(ctx: AdapterContext): Promise<AdapterResult> {
    const apiKey = ctx.credentials.apiKey || ctx.credentials.accessToken;
    const url = new URL("https://connectors.windsor.ai/all");
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set("date_from", ctx.startDate);
    url.searchParams.set("date_to", ctx.endDate);
    url.searchParams.set("fields", "date,source,account_name,campaign,clicks,impressions,spend,revenue,conversions");
    const json = await fetchJson<{ data?: Array<Record<string, unknown>> }>("Windsor.ai", url.toString());
    await ctx.archive("all", json);

    const cache = new Map<string, string>();
    const metrics: MetricInput[] = [];
    for (const row of json.data ?? []) {
      const date = String(row.date || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const channel = mapSource(String(row.source || "windsor"));
      const campaignName = String(row.campaign || "(no campaign)");
      const campaignId = await upsertCampaign(
        ctx.wdb,
        {
          channel,
          accountId: ctx.connection.accountId,
          externalId: `windsor:${String(row.source || "")}:${campaignName}`,
          name: campaignName,
          currency: ctx.currency,
          status: "REPORTING",
        },
        cache,
      );
      metrics.push({
        date,
        channel,
        sourceType: "paid",
        accountId: ctx.connection.accountId,
        campaignId,
        attributionWindow: "windsor_bridge",
        currency: ctx.currency,
        spend: Number(row.spend || 0),
        impressions: Number(row.impressions || 0),
        clicks: Number(row.clicks || 0),
        conversions: Number(row.conversions || 0),
        revenue: Number(row.revenue || 0),
      });
    }
    const rowsUpserted = await upsertMetrics(ctx.wdb, metrics);
    return { rowsUpserted, creativesMirrored: 0 };
  },
};
