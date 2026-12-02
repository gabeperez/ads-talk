import { fetchJson } from "../http.ts";
import { needsParentName, saveParentName } from "../parent-names.ts";
import { type MetricInput, upsertCampaign, upsertMetrics } from "../store.ts";
import type { AdapterContext, AdapterResult, ChannelAdapter } from "./types.ts";

interface Ga4Report {
  rows?: Array<{ dimensionValues: Array<{ value: string }>; metricValues: Array<{ value: string }> }>;
  rowCount?: number;
}

const PAGE_SIZE = 10_000;

export const ga4Adapter: ChannelAdapter = {
  channel: "ga4",
  platform: "Google Analytics",
  async sync(ctx: AdapterContext): Promise<AdapterResult> {
    const propertyId = ctx.connection.accountId.replace(/^properties\//, "");
    const url = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;
    const metrics: MetricInput[] = [];
    const cache = new Map<string, string>();
    const raw: unknown[] = [];

    // The GA4 account (parent of the property) feeds brand suggestions. One call per sync
    // at most, and only until it is known.
    if (needsParentName(ctx)) {
      try {
        const summaries = await fetchJson<{
          accountSummaries?: Array<{ displayName?: string; propertySummaries?: Array<{ property: string }> }>;
        }>("Google Analytics", "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200", {
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
        });
        const owner = (summaries.accountSummaries ?? []).find((a) =>
          (a.propertySummaries ?? []).some((p) => p.property.replace(/^properties\//, "") === propertyId),
        );
        await saveParentName(ctx, owner?.displayName);
      } catch {
        await saveParentName(ctx, null);
      }
    }

    let offset = 0;
    for (let page = 0; page < 10; page++) {
      // keyEvents replaced the deprecated "conversions" metric in the GA4 Data API.
      const report = await fetchJson<Ga4Report>("Google Analytics", url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ctx.credentials.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          dateRanges: [{ startDate: ctx.startDate, endDate: ctx.endDate }],
          dimensions: [{ name: "date" }, { name: "sessionDefaultChannelGroup" }],
          metrics: [{ name: "sessions" }, { name: "keyEvents" }, { name: "totalRevenue" }],
          limit: PAGE_SIZE,
          offset,
        }),
      });
      raw.push(report);
      for (const row of report.rows ?? []) {
        const rawDate = row.dimensionValues[0]?.value ?? "";
        if (rawDate.length !== 8) continue;
        const date = `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`;
        const group = row.dimensionValues[1]?.value || "(other)";
        const campaignId = await upsertCampaign(
          ctx.wdb,
          {
            channel: "ga4",
            accountId: propertyId,
            externalId: `channel_group:${group}`,
            name: group,
            currency: ctx.currency,
            status: "REPORTING",
          },
          cache,
        );
        metrics.push({
          date,
          channel: "ga4",
          sourceType: "web",
          accountId: propertyId,
          campaignId,
          attributionWindow: "ga4_data_driven",
          currency: ctx.currency,
          sessions: Number(row.metricValues[0]?.value || 0),
          conversions: Number(row.metricValues[1]?.value || 0),
          revenue: Number(row.metricValues[2]?.value || 0),
        });
      }
      offset += PAGE_SIZE;
      if (!report.rowCount || offset >= report.rowCount) break;
    }
    await ctx.archive("report", raw);
    const rowsUpserted = await upsertMetrics(ctx.wdb, metrics);
    return { rowsUpserted, creativesMirrored: 0 };
  },
};
