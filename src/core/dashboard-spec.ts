import { z } from "zod";

// Guarded declarative dashboard specification (json-render compatible).
// Every widget binds to a verified semantic query key; the UI renders strictly from this catalog.
export const DashboardWidgetSchema = z.discriminatedUnion("type", [
  z.object({
    id: z.string(),
    type: z.literal("kpi_strip"),
    title: z.string(),
    metrics: z.array(
      z.enum(["spend", "revenue", "blendedMer", "cpa", "roas", "ctr", "hookRate", "organicReach"]),
    ),
  }),
  z.object({
    id: z.string(),
    type: z.literal("trend_chart"),
    title: z.string(),
    chartKind: z.enum(["line", "area", "bar"]).default("area"),
    primaryMetric: z.enum(["spend", "revenue", "cpa", "roas", "ctr", "conversions", "impressions"]),
    secondaryMetric: z.enum(["spend", "revenue", "cpa", "roas", "ctr", "conversions", "impressions"]).optional(),
    channels: z.array(z.string()).optional(),
  }),
  z.object({
    id: z.string(),
    type: z.literal("channel_table"),
    title: z.string(),
    sourceTypes: z.array(z.enum(["paid", "organic", "web", "revenue"])).optional(),
  }),
  z.object({
    id: z.string(),
    type: z.literal("campaign_table"),
    title: z.string(),
    limit: z.number().int().min(5).max(50).default(25),
  }),
  z.object({
    id: z.string(),
    type: z.literal("creative_strip"),
    title: z.string(),
    sourceType: z.enum(["all", "paid", "organic"]).default("all"),
    sortBy: z.enum(["spend", "roas", "cpa", "hookRate", "ctr", "organicEngagementRate"]).default("roas"),
    tagFilter: z.string().optional(),
    limit: z.number().int().min(2).max(12).default(6),
  }),
  z.object({
    id: z.string(),
    type: z.literal("audience_breakdown"),
    title: z.string(),
    dimensionType: z.enum(["placement", "geo", "age_gender", "targeting", "landing_page"]),
    channel: z.string().optional(),
  }),
]);

export const DashboardSpecSchema = z.object({
  version: z.literal("1.0").default("1.0"),
  title: z.string().min(2).max(120),
  description: z.string().max(400).optional(),
  defaultDateRangeDays: z.number().int().min(7).max(365).default(30),
  accountIds: z.array(z.string()).optional(),
  attributionWindow: z.string().default("7d_click_1d_view"),
  widgets: z.array(DashboardWidgetSchema).min(1).max(8),
});

export type DashboardSpec = z.infer<typeof DashboardSpecSchema>;
export type DashboardWidget = z.infer<typeof DashboardWidgetSchema>;

// Deterministic prompt-to-dashboard composer so dynamic dashboards work immediately even without a BYOK key,
// and can be upgraded with BYOK Claude/OpenAI/Gemini via Cloudflare AI Gateway when configured.
export function composeDashboardFromPrompt(prompt: string): DashboardSpec {
  const lower = prompt.toLowerCase();
  const widgets: DashboardWidget[] = [];

  const channels: string[] = [];
  if (lower.includes("meta") || lower.includes("facebook") || lower.includes("instagram")) {
    channels.push("meta_ads", "instagram_organic", "facebook_organic");
  }
  if (lower.includes("tiktok")) channels.push("tiktok_ads", "tiktok_organic");
  if (lower.includes("google")) channels.push("google_ads", "ga4");
  if (lower.includes("linkedin")) channels.push("linkedin_ads", "linkedin_organic");
  if (lower.includes("x ") || lower.includes("twitter")) channels.push("x_ads");
  if (lower.includes("youtube")) channels.push("youtube_organic");

  widgets.push({
    id: "w_kpi",
    type: "kpi_strip",
    title: "Blended Performance Summary",
    metrics: lower.includes("organic")
      ? ["spend", "revenue", "blendedMer", "organicReach", "cpa"]
      : ["spend", "revenue", "blendedMer", "cpa", "roas"],
  });

  if (lower.includes("cpa") || lower.includes("cac")) {
    widgets.push({
      id: "w_trend_cpa",
      type: "trend_chart",
      title: "Daily Spend vs. CPA Trend",
      chartKind: "line",
      primaryMetric: "spend",
      secondaryMetric: "cpa",
      channels: channels.length > 0 ? channels : undefined,
    });
  } else {
    widgets.push({
      id: "w_trend_rev",
      type: "trend_chart",
      title: "Spend vs. Attributed Revenue Trend",
      chartKind: "area",
      primaryMetric: "spend",
      secondaryMetric: "revenue",
      channels: channels.length > 0 ? channels : undefined,
    });
  }

  if (lower.includes("creative") || lower.includes("hook") || lower.includes("ugc") || lower.includes("reel") || lower.includes("fatigue")) {
    widgets.push({
      id: "w_creatives",
      type: "creative_strip",
      title: lower.includes("organic")
        ? "Top Paid & Organic Creatives"
        : "Top Performing Creatives",
      sourceType: lower.includes("organic") ? "all" : "paid",
      sortBy: lower.includes("hook") ? "hookRate" : lower.includes("cpa") ? "cpa" : "roas",
      tagFilter: lower.includes("ugc") ? "ugc" : undefined,
      limit: 6,
    });
  }

  if (lower.includes("placement") || lower.includes("geo") || lower.includes("audience") || lower.includes("age") || lower.includes("landing")) {
    const dimensionType = lower.includes("geo")
      ? "geo"
      : lower.includes("age")
        ? "age_gender"
        : lower.includes("landing")
          ? "landing_page"
          : lower.includes("targeting") || lower.includes("audience")
            ? "targeting"
            : "placement";
    widgets.push({
      id: "w_audience",
      type: "audience_breakdown",
      title: `Breakdown by ${dimensionType.replace("_", " ")}`,
      dimensionType,
      channel: channels[0],
    });
  }

  if (
    lower.includes("campaign") ||
    lower.includes("overview") ||
    lower.includes("performance") ||
    lower.includes("comprehensive") ||
    lower.includes("all ")
  ) {
    widgets.push({
      id: "w_campaigns",
      type: "campaign_table",
      title: "Campaign Performance Breakdown",
      limit: 25,
    });
  }

  widgets.push({
    id: "w_channels",
    type: "channel_table",
    title: "Cross-Channel Rollup",
    sourceTypes: lower.includes("organic") ? ["paid", "organic", "web", "revenue"] : undefined,
  });

  const days = lower.includes("7 day") || lower.includes("week")
    ? 7
    : lower.includes("2026") || lower.includes("2025") || lower.includes("ytd") || lower.includes("year") || lower.includes("365") || lower.includes("all time")
      ? 365
      : lower.includes("90 day") || lower.includes("quarter") || lower.includes("q4")
        ? 90
        : 30;

  return {
    version: "1.0",
    title: prompt.trim().slice(0, 72) || "Executive Cross-Channel Snapshot",
    description: `Generated from prompt: "${prompt.trim().slice(0, 180)}"`,
    defaultDateRangeDays: days,
    attributionWindow: "7d_click_1d_view",
    widgets,
  };
}
