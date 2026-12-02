import { z } from "zod";
import type { CreativeTags } from "./types.ts";
import type { WorkspaceDB } from "./workspace-db.ts";

// Verified Semantic Metric & Dimension Registry.
// LLMs and dashboards query only these named definitions; they never construct raw SQL.

export const MetricQuerySchema = z.object({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  channels: z.array(z.string()).optional(),
  accountIds: z.array(z.string()).optional(),
  sourceTypes: z.array(z.enum(["paid", "organic", "web", "revenue"])).optional(),
  groupBy: z.enum(["date", "channel", "account", "campaign", "creative", "source_type", "none"]).default("date"),
  attributionWindow: z.string().optional(),
  limit: z.number().int().min(1).max(366).default(60),
});

export type MetricQueryInput = z.infer<typeof MetricQuerySchema>;

export interface ComputedMetrics {
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  video3sViews: number;
  videoThruplays: number;
  conversions: number;
  revenue: number;
  organicLikes: number;
  organicComments: number;
  organicShares: number;
  organicSaves: number;
  sessions: number;
  frequency: number;
  // Derived metrics computed deterministically
  cpm: number;
  cpc: number;
  ctr: number;
  cpa: number;
  cvr: number;
  roas: number;
  hookRate: number;
  holdRate: number;
  organicEngagementRate: number;
}

export function deriveMetrics(raw: {
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  video3sViews: number;
  videoThruplays: number;
  conversions: number;
  revenue: number;
  organicLikes: number;
  organicComments: number;
  organicShares: number;
  organicSaves: number;
  sessions: number;
  frequency: number;
}): ComputedMetrics {
  const safe = (num: number, den: number) => (den > 0 ? Number((num / den).toFixed(2)) : 0);
  const organicEngagements =
    raw.organicLikes + raw.organicComments + raw.organicShares + raw.organicSaves;

  return {
    ...raw,
    cpm: safe(raw.spend * 1000, raw.impressions),
    cpc: safe(raw.spend, raw.clicks),
    ctr: safe(raw.clicks * 100, raw.impressions),
    cpa: safe(raw.spend, raw.conversions),
    cvr: safe(raw.conversions * 100, raw.clicks),
    roas: safe(raw.revenue, raw.spend),
    hookRate: safe(raw.video3sViews * 100, raw.impressions),
    holdRate: safe(raw.videoThruplays * 100, raw.video3sViews),
    organicEngagementRate: safe(organicEngagements * 100, Math.max(raw.reach, raw.impressions)),
  };
}

interface RawAggRow {
  group_key: string;
  group_label: string;
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  video_3s_views: number;
  video_thruplays: number;
  conversions: number;
  revenue: number;
  organic_likes: number;
  organic_comments: number;
  organic_shares: number;
  organic_saves: number;
  sessions: number;
  avg_frequency: number;
  currency: string;
  attribution_window: string;
}

export async function querySemanticMetrics(wdb: WorkspaceDB, input: MetricQueryInput) {
  const parsed = MetricQuerySchema.parse(input);
  const ws = await wdb.getWorkspace();

  const clauses: string[] = ["dm.workspace_id = ?", "dm.date >= ?", "dm.date <= ?"];
  const params: unknown[] = [parsed.startDate, parsed.endDate];

  if (parsed.channels && parsed.channels.length > 0) {
    clauses.push(`dm.channel IN (${parsed.channels.map(() => "?").join(", ")})`);
    params.push(...parsed.channels);
  }
  if (parsed.accountIds && parsed.accountIds.length > 0) {
    clauses.push(`dm.account_id IN (${parsed.accountIds.map(() => "?").join(", ")})`);
    params.push(...parsed.accountIds);
  }
  if (parsed.sourceTypes && parsed.sourceTypes.length > 0) {
    clauses.push(`dm.source_type IN (${parsed.sourceTypes.map(() => "?").join(", ")})`);
    params.push(...parsed.sourceTypes);
  }
  if (parsed.attributionWindow) {
    clauses.push("dm.attribution_window = ?");
    params.push(parsed.attributionWindow);
  }

  let selectGroup = `'all' AS group_key, 'All' AS group_label`;
  let groupClause = "";
  let joinClause = "";
  let orderClause = "ORDER BY spend DESC";

  switch (parsed.groupBy) {
    case "date":
      selectGroup = `dm.date AS group_key, dm.date AS group_label`;
      groupClause = "GROUP BY dm.date";
      orderClause = "ORDER BY dm.date ASC";
      break;
    case "channel":
      selectGroup = `dm.channel AS group_key, dm.channel AS group_label`;
      groupClause = "GROUP BY dm.channel";
      break;
    case "account":
      joinClause = "LEFT JOIN connections cn ON cn.account_id = dm.account_id AND cn.channel = dm.channel AND cn.workspace_id = dm.workspace_id";
      selectGroup = `COALESCE(dm.account_id, 'unassigned') AS group_key, COALESCE(cn.account_name, dm.account_id, dm.channel) AS group_label`;
      groupClause = "GROUP BY group_key, group_label";
      orderClause = "ORDER BY spend DESC, impressions DESC, sessions DESC";
      break;
    case "source_type":
      selectGroup = `dm.source_type AS group_key, dm.source_type AS group_label`;
      groupClause = "GROUP BY dm.source_type";
      break;
    case "campaign":
      joinClause = "LEFT JOIN campaigns c ON c.id = dm.campaign_id AND c.workspace_id = dm.workspace_id";
      selectGroup = `COALESCE(dm.campaign_id, 'unattributed') AS group_key, COALESCE(c.name, dm.channel || ' (Unassigned)') AS group_label`;
      groupClause = "GROUP BY group_key, group_label";
      orderClause = "ORDER BY spend DESC, impressions DESC";
      break;
    case "creative":
      joinClause = "LEFT JOIN creative_assets ca ON ca.id = dm.creative_id AND ca.workspace_id = dm.workspace_id";
      selectGroup = `COALESCE(dm.creative_id, 'none') AS group_key, COALESCE(ca.title, 'No Creative') AS group_label`;
      groupClause = "GROUP BY group_key, group_label";
      break;
    case "none":
      orderClause = "";
      break;
  }

  const sql = `
    SELECT
      ${selectGroup},
      COALESCE(SUM(dm.spend), 0) AS spend,
      COALESCE(SUM(dm.impressions), 0) AS impressions,
      COALESCE(SUM(dm.reach), 0) AS reach,
      COALESCE(SUM(dm.clicks), 0) AS clicks,
      COALESCE(SUM(dm.video_3s_views), 0) AS video_3s_views,
      COALESCE(SUM(dm.video_thruplays), 0) AS video_thruplays,
      COALESCE(SUM(dm.conversions), 0) AS conversions,
      COALESCE(SUM(dm.revenue), 0) AS revenue,
      COALESCE(SUM(dm.organic_likes), 0) AS organic_likes,
      COALESCE(SUM(dm.organic_comments), 0) AS organic_comments,
      COALESCE(SUM(dm.organic_shares), 0) AS organic_shares,
      COALESCE(SUM(dm.organic_saves), 0) AS organic_saves,
      COALESCE(SUM(dm.sessions), 0) AS sessions,
      COALESCE(AVG(NULLIF(dm.frequency, 0)), 0) AS avg_frequency,
      COALESCE(MAX(dm.currency), '') AS currency,
      COALESCE(MAX(dm.attribution_window), '7d_click_1d_view') AS attribution_window
    FROM daily_metrics dm
    ${joinClause}
    WHERE ${clauses.join(" AND ")}
    ${groupClause}
    ${orderClause}
    LIMIT ?
  `;

  const rows = await wdb.all<RawAggRow>(sql, ...params, parsed.limit);

  const items = rows.map((row) => ({
    key: row.group_key,
    label: row.group_label,
    currency: row.currency || ws.currency,
    attributionWindow: row.attribution_window,
    metrics: deriveMetrics({
      spend: Number(row.spend || 0),
      impressions: Number(row.impressions || 0),
      reach: Number(row.reach || 0),
      clicks: Number(row.clicks || 0),
      video3sViews: Number(row.video_3s_views || 0),
      videoThruplays: Number(row.video_thruplays || 0),
      conversions: Number(row.conversions || 0),
      revenue: Number(row.revenue || 0),
      organicLikes: Number(row.organic_likes || 0),
      organicComments: Number(row.organic_comments || 0),
      organicShares: Number(row.organic_shares || 0),
      organicSaves: Number(row.organic_saves || 0),
      sessions: Number(row.sessions || 0),
      frequency: Number(row.avg_frequency || 0),
    }),
  }));

  const totalsRaw = items.reduce(
    (acc, item) => ({
      spend: acc.spend + item.metrics.spend,
      impressions: acc.impressions + item.metrics.impressions,
      reach: acc.reach + item.metrics.reach,
      clicks: acc.clicks + item.metrics.clicks,
      video3sViews: acc.video3sViews + item.metrics.video3sViews,
      videoThruplays: acc.videoThruplays + item.metrics.videoThruplays,
      conversions: acc.conversions + item.metrics.conversions,
      revenue: acc.revenue + item.metrics.revenue,
      organicLikes: acc.organicLikes + item.metrics.organicLikes,
      organicComments: acc.organicComments + item.metrics.organicComments,
      organicShares: acc.organicShares + item.metrics.organicShares,
      organicSaves: acc.organicSaves + item.metrics.organicSaves,
      sessions: acc.sessions + item.metrics.sessions,
      frequency: Math.max(acc.frequency, item.metrics.frequency),
    }),
    {
      spend: 0,
      impressions: 0,
      reach: 0,
      clicks: 0,
      video3sViews: 0,
      videoThruplays: 0,
      conversions: 0,
      revenue: 0,
      organicLikes: 0,
      organicComments: 0,
      organicShares: 0,
      organicSaves: 0,
      sessions: 0,
      frequency: 0,
    },
  );

  const totals = deriveMetrics(totalsRaw);
  const blendedMer = totals.spend > 0 ? Number((totals.revenue / totals.spend).toFixed(2)) : 0;

  return {
    workspaceId: wdb.workspaceId,
    currency: ws.currency,
    attributionWindow: parsed.attributionWindow ?? "7d_click_1d_view",
    dateRange: { startDate: parsed.startDate, endDate: parsed.endDate },
    groupBy: parsed.groupBy,
    semanticQuery: {
      source: "daily_metrics",
      filters: {
        channels: parsed.channels ?? "all",
        sourceTypes: parsed.sourceTypes ?? "all",
        attributionWindow: parsed.attributionWindow ?? "default",
      },
    },
    totals: {
      ...totals,
      blendedMer,
      blendedCac: totals.cpa,
      monthlyBudgetTarget: ws.monthly_budget_target,
      budgetPacingPct:
        ws.monthly_budget_target && ws.monthly_budget_target > 0
          ? Number(((totals.spend / ws.monthly_budget_target) * 100).toFixed(1))
          : null,
    },
    rows: items,
  };
}

export interface CreativePerformanceRow {
  id: string;
  channel: string;
  sourceType: "paid" | "organic";
  externalId: string;
  phash: string | null;
  mediaType: string;
  title: string;
  caption: string | null;
  r2ThumbKey: string | null;
  r2MediaKey: string | null;
  aspectRatio: string | null;
  durationSec: number | null;
  tags: CreativeTags;
  landingUrl: string | null;
  metrics: ComputedMetrics;
  fatigueFlag: boolean;
  boostCandidate: boolean;
  groupedInstances: number;
}

export async function getTopCreatives(
  wdb: WorkspaceDB,
  opts: {
    startDate: string;
    endDate: string;
    sourceType?: "all" | "paid" | "organic";
    channel?: string;
    tagFilter?: string;
    sortBy?: "spend" | "roas" | "cpa" | "hookRate" | "ctr" | "organicEngagementRate";
    limit?: number;
  },
): Promise<CreativePerformanceRow[]> {
  const clauses = ["ca.workspace_id = ?"];
  const params: unknown[] = [];

  if (opts.sourceType && opts.sourceType !== "all") {
    clauses.push("ca.source_type = ?");
    params.push(opts.sourceType);
  }
  if (opts.channel && opts.channel !== "all") {
    clauses.push("ca.channel = ?");
    params.push(opts.channel);
  }

  const sql = `
    SELECT
      ca.*,
      COALESCE(SUM(dm.spend), 0) AS spend,
      COALESCE(SUM(dm.impressions), 0) AS impressions,
      COALESCE(SUM(dm.reach), 0) AS reach,
      COALESCE(SUM(dm.clicks), 0) AS clicks,
      COALESCE(SUM(dm.video_3s_views), 0) AS video_3s_views,
      COALESCE(SUM(dm.video_thruplays), 0) AS video_thruplays,
      COALESCE(SUM(dm.conversions), 0) AS conversions,
      COALESCE(SUM(dm.revenue), 0) AS revenue,
      COALESCE(SUM(dm.organic_likes), 0) AS organic_likes,
      COALESCE(SUM(dm.organic_comments), 0) AS organic_comments,
      COALESCE(SUM(dm.organic_shares), 0) AS organic_shares,
      COALESCE(SUM(dm.organic_saves), 0) AS organic_saves,
      COALESCE(SUM(dm.sessions), 0) AS sessions,
      COALESCE(AVG(NULLIF(dm.frequency, 0)), 0) AS avg_frequency
    FROM creative_assets ca
    LEFT JOIN daily_metrics dm
      ON dm.creative_id = ca.id
      AND dm.workspace_id = ca.workspace_id
      AND dm.date >= ?
      AND dm.date <= ?
    WHERE ${clauses.join(" AND ")}
    GROUP BY ca.id
    LIMIT ?
  `;

  // Note: WorkspaceDB.all binds workspaceId as param #1. Because dm.date >= ? comes before ca.workspace_id = ?,
  // keep ca.workspace_id = ? first by putting date filters in a subquery or reordering clauses cleanly.
  const orderedSql = `
    SELECT
      ca.*,
      COALESCE(agg.spend, 0) AS spend,
      COALESCE(agg.impressions, 0) AS impressions,
      COALESCE(agg.reach, 0) AS reach,
      COALESCE(agg.clicks, 0) AS clicks,
      COALESCE(agg.video_3s_views, 0) AS video_3s_views,
      COALESCE(agg.video_thruplays, 0) AS video_thruplays,
      COALESCE(agg.conversions, 0) AS conversions,
      COALESCE(agg.revenue, 0) AS revenue,
      COALESCE(agg.organic_likes, 0) AS organic_likes,
      COALESCE(agg.organic_comments, 0) AS organic_comments,
      COALESCE(agg.organic_shares, 0) AS organic_shares,
      COALESCE(agg.organic_saves, 0) AS organic_saves,
      COALESCE(agg.sessions, 0) AS sessions,
      COALESCE(agg.avg_frequency, 0) AS avg_frequency
    FROM creative_assets ca
    LEFT JOIN (
      SELECT
        creative_id,
        SUM(spend) AS spend,
        SUM(impressions) AS impressions,
        SUM(reach) AS reach,
        SUM(clicks) AS clicks,
        SUM(video_3s_views) AS video_3s_views,
        SUM(video_thruplays) AS video_thruplays,
        SUM(conversions) AS conversions,
        SUM(revenue) AS revenue,
        SUM(organic_likes) AS organic_likes,
        SUM(organic_comments) AS organic_comments,
        SUM(organic_shares) AS organic_shares,
        SUM(organic_saves) AS organic_saves,
        SUM(sessions) AS sessions,
        AVG(NULLIF(frequency, 0)) AS avg_frequency
      FROM daily_metrics
      WHERE workspace_id = ? AND date >= ? AND date <= ?
      GROUP BY creative_id
    ) agg ON agg.creative_id = ca.id
    WHERE ${clauses.join(" AND ")}
    LIMIT ?
  `;

  void sql;
  const rows = await wdb.all<{
    id: string;
    channel: string;
    source_type: "paid" | "organic";
    external_id: string;
    phash: string | null;
    media_type: string;
    title: string;
    caption: string | null;
    r2_thumb_key: string | null;
    r2_media_key: string | null;
    aspect_ratio: string | null;
    duration_sec: number | null;
    ai_tags_json: string;
    landing_url: string | null;
    spend: number;
    impressions: number;
    reach: number;
    clicks: number;
    video_3s_views: number;
    video_thruplays: number;
    conversions: number;
    revenue: number;
    organic_likes: number;
    organic_comments: number;
    organic_shares: number;
    organic_saves: number;
    sessions: number;
    avg_frequency: number;
  }>(orderedSql, opts.startDate, opts.endDate, wdb.workspaceId, ...params, opts.limit ?? 100);

  // Count pHash duplicates within workspace to show cross-channel/campaign reuse.
  const phashCounts = new Map<string, number>();
  for (const r of rows) {
    if (r.phash) phashCounts.set(r.phash, (phashCounts.get(r.phash) ?? 0) + 1);
  }

  const organicRates = rows
    .filter((r) => r.source_type === "organic")
    .map((r) => {
      const eng = r.organic_likes + r.organic_comments + r.organic_shares + r.organic_saves;
      const denom = Math.max(r.reach, r.impressions);
      return denom > 0 ? (eng * 100) / denom : 0;
    })
    .sort((a, b) => a - b);
  const medianOrganicRate =
    organicRates.length > 0 ? organicRates[Math.floor(organicRates.length / 2)]! : 3.0;

  let mapped: CreativePerformanceRow[] = rows.map((r) => {
    const metrics = deriveMetrics({
      spend: Number(r.spend || 0),
      impressions: Number(r.impressions || 0),
      reach: Number(r.reach || 0),
      clicks: Number(r.clicks || 0),
      video3sViews: Number(r.video_3s_views || 0),
      videoThruplays: Number(r.video_thruplays || 0),
      conversions: Number(r.conversions || 0),
      revenue: Number(r.revenue || 0),
      organicLikes: Number(r.organic_likes || 0),
      organicComments: Number(r.organic_comments || 0),
      organicShares: Number(r.organic_shares || 0),
      organicSaves: Number(r.organic_saves || 0),
      sessions: Number(r.sessions || 0),
      frequency: Number(r.avg_frequency || 0),
    });

    const tags = JSON.parse(r.ai_tags_json || "{}") as CreativeTags;
    const fatigueFlag = r.source_type === "paid" && metrics.frequency >= 3.2 && metrics.ctr < 1.2;
    const boostThreshold =
      organicRates.length < 3 ? 4.0 : Math.max(medianOrganicRate * 1.2, 4.0);
    const boostCandidate =
      r.source_type === "organic" &&
      metrics.spend === 0 &&
      metrics.organicEngagementRate >= boostThreshold;

    return {
      id: r.id,
      channel: r.channel,
      sourceType: r.source_type,
      externalId: r.external_id,
      phash: r.phash,
      mediaType: r.media_type,
      title: r.title,
      caption: r.caption,
      r2ThumbKey: r.r2_thumb_key,
      r2MediaKey: r.r2_media_key,
      aspectRatio: r.aspect_ratio,
      durationSec: r.duration_sec,
      tags,
      landingUrl: r.landing_url,
      metrics,
      fatigueFlag,
      boostCandidate,
      groupedInstances: r.phash ? phashCounts.get(r.phash) ?? 1 : 1,
    };
  });

  if (opts.tagFilter && opts.tagFilter.trim() !== "") {
    const needle = opts.tagFilter.trim().toLowerCase();
    mapped = mapped.filter((item) =>
      Object.values(item.tags).some((v) => typeof v === "string" && v.toLowerCase().includes(needle)),
    );
  }

  const sortBy = opts.sortBy ?? "spend";
  mapped.sort((a, b) => {
    if (sortBy === "cpa") {
      const ac = a.metrics.cpa || Number.MAX_SAFE_INTEGER;
      const bc = b.metrics.cpa || Number.MAX_SAFE_INTEGER;
      return ac - bc;
    }
    return b.metrics[sortBy] - a.metrics[sortBy];
  });

  return mapped;
}

// Root-cause CPA/ROAS decomposition: splits performance shifts into CPM, CTR, and CVR drivers.
export async function explainMetricChange(
  wdb: WorkspaceDB,
  opts: {
    currentStart: string;
    currentEnd: string;
    previousStart: string;
    previousEnd: string;
    channel?: string;
  },
) {
  const [curr, prev, byChannelCurr, byChannelPrev] = await Promise.all([
    querySemanticMetrics(wdb, {
      startDate: opts.currentStart,
      endDate: opts.currentEnd,
      channels: opts.channel ? [opts.channel] : undefined,
      sourceTypes: ["paid"],
      groupBy: "none",
      limit: 1,
    }),
    querySemanticMetrics(wdb, {
      startDate: opts.previousStart,
      endDate: opts.previousEnd,
      channels: opts.channel ? [opts.channel] : undefined,
      sourceTypes: ["paid"],
      groupBy: "none",
      limit: 1,
    }),
    querySemanticMetrics(wdb, {
      startDate: opts.currentStart,
      endDate: opts.currentEnd,
      channels: opts.channel ? [opts.channel] : undefined,
      sourceTypes: ["paid"],
      groupBy: "campaign",
      limit: 10,
    }),
    querySemanticMetrics(wdb, {
      startDate: opts.previousStart,
      endDate: opts.previousEnd,
      channels: opts.channel ? [opts.channel] : undefined,
      sourceTypes: ["paid"],
      groupBy: "campaign",
      limit: 10,
    }),
  ]);

  const pctDelta = (now: number, before: number) =>
    before > 0 ? Number((((now - before) / before) * 100).toFixed(1)) : now > 0 ? 100 : 0;

  const c = curr.totals;
  const p = prev.totals;

  const deltas = {
    spendPct: pctDelta(c.spend, p.spend),
    cpaPct: pctDelta(c.cpa, p.cpa),
    roasPct: pctDelta(c.roas, p.roas),
    cpmPct: pctDelta(c.cpm, p.cpm),
    ctrPct: pctDelta(c.ctr, p.ctr),
    cvrPct: pctDelta(c.cvr, p.cvr),
  };

  // Identify primary driver among CPM (auction cost), CTR (creative hook), and CVR (landing/offer).
  const drivers = [
    { factor: "CPM (auction cost)", impactPct: deltas.cpmPct },
    { factor: "CTR (creative engagement)", impactPct: -deltas.ctrPct },
    { factor: "CVR (landing page / offer)", impactPct: -deltas.cvrPct },
  ].sort((a, b) => Math.abs(b.impactPct) - Math.abs(a.impactPct));

  const prevCampaignMap = new Map(byChannelPrev.rows.map((r) => [r.key, r.metrics]));
  const campaignMovers = byChannelCurr.rows
    .map((r) => {
      const prior = prevCampaignMap.get(r.key);
      return {
        campaignId: r.key,
        campaignName: r.label,
        currentSpend: r.metrics.spend,
        currentCpa: r.metrics.cpa,
        cpaDeltaPct: prior ? pctDelta(r.metrics.cpa, prior.cpa) : 0,
        ctrDeltaPct: prior ? pctDelta(r.metrics.ctr, prior.ctr) : 0,
      };
    })
    .sort((a, b) => Math.abs(b.cpaDeltaPct) - Math.abs(a.cpaDeltaPct))
    .slice(0, 5);

  return {
    currency: curr.currency,
    currentPeriod: { start: opts.currentStart, end: opts.currentEnd, totals: c },
    previousPeriod: { start: opts.previousStart, end: opts.previousEnd, totals: p },
    deltas,
    primaryDriver: drivers[0] ?? { factor: "Insufficient data", impactPct: 0 },
    drivers,
    topCampaignMovers: campaignMovers,
  };
}

export async function getAudienceBreakdowns(
  wdb: WorkspaceDB,
  opts: {
    startDate: string;
    endDate: string;
    dimensionType: "placement" | "geo" | "age_gender" | "targeting" | "landing_page";
    channel?: string;
  },
) {
  const clauses = ["workspace_id = ?", "dimension_type = ?", "date >= ?", "date <= ?"];
  const params: unknown[] = [opts.dimensionType, opts.startDate, opts.endDate];
  if (opts.channel && opts.channel !== "all") {
    clauses.push("channel = ?");
    params.push(opts.channel);
  }

  const rows = await wdb.all<{
    channel: string;
    dimension_value: string;
    spend: number;
    impressions: number;
    clicks: number;
    conversions: number;
    revenue: number;
    avg_frequency: number;
  }>(
    `SELECT
       channel,
       dimension_value,
       COALESCE(SUM(spend), 0) AS spend,
       COALESCE(SUM(impressions), 0) AS impressions,
       COALESCE(SUM(clicks), 0) AS clicks,
       COALESCE(SUM(conversions), 0) AS conversions,
       COALESCE(SUM(revenue), 0) AS revenue,
       COALESCE(AVG(NULLIF(frequency, 0)), 0) AS avg_frequency
     FROM audience_breakdowns
     WHERE ${clauses.join(" AND ")}
     GROUP BY channel, dimension_value
     ORDER BY spend DESC
     LIMIT 50`,
    ...params,
  );

  return rows.map((r) => ({
    channel: r.channel,
    dimensionValue: r.dimension_value,
    metrics: deriveMetrics({
      spend: Number(r.spend || 0),
      impressions: Number(r.impressions || 0),
      reach: 0,
      clicks: Number(r.clicks || 0),
      video3sViews: 0,
      videoThruplays: 0,
      conversions: Number(r.conversions || 0),
      revenue: Number(r.revenue || 0),
      organicLikes: 0,
      organicComments: 0,
      organicShares: 0,
      organicSaves: 0,
      sessions: 0,
      frequency: Number(r.avg_frequency || 0),
    }),
    saturated: Number(r.avg_frequency || 0) >= 3.5,
  }));
}

// 3-day creative fatigue detector: flags creatives with rising frequency + declining CTR.
export async function detectThreeDayFatigue(wdb: WorkspaceDB, asOfDate: string) {
  const rows = await wdb.all<{
    creative_id: string;
    title: string;
    channel: string;
    date: string;
    frequency: number;
    ctr: number;
    spend: number;
  }>(
    `SELECT
       dm.creative_id,
       ca.title,
       dm.channel,
       dm.date,
       dm.frequency,
       CASE WHEN dm.impressions > 0 THEN (dm.clicks * 100.0 / dm.impressions) ELSE 0 END AS ctr,
       dm.spend
     FROM daily_metrics dm
     JOIN creative_assets ca ON ca.id = dm.creative_id AND ca.workspace_id = dm.workspace_id
     WHERE dm.workspace_id = ?
       AND dm.source_type = 'paid'
       AND dm.creative_id IS NOT NULL
       AND dm.date <= ?
     ORDER BY dm.creative_id, dm.date DESC`,
    asOfDate,
  );

  const grouped = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = grouped.get(r.creative_id) ?? [];
    if (list.length < 3) {
      list.push(r);
      grouped.set(r.creative_id, list);
    }
  }

  const fatigued: Array<{
    creativeId: string;
    title: string;
    channel: string;
    latestFrequency: number;
    latestCtr: number;
    threeDaySpend: number;
    reason: string;
  }> = [];

  for (const [creativeId, days] of grouped.entries()) {
    if (days.length < 3) continue;
    const [d0, d1, d2] = days; // d0 is newest, d2 is oldest
    if (!d0 || !d1 || !d2) continue;
    const freqRising = d0.frequency > d1.frequency && d1.frequency > d2.frequency && d0.frequency >= 2.5;
    const ctrFalling = d0.ctr < d1.ctr && d1.ctr < d2.ctr;
    if (freqRising && ctrFalling) {
      fatigued.push({
        creativeId,
        title: d0.title,
        channel: d0.channel,
        latestFrequency: Number(d0.frequency.toFixed(2)),
        latestCtr: Number(d0.ctr.toFixed(2)),
        threeDaySpend: Number((d0.spend + d1.spend + d2.spend).toFixed(2)),
        reason: `Frequency climbed ${d2.frequency.toFixed(1)} -> ${d0.frequency.toFixed(1)} while CTR fell ${d2.ctr.toFixed(2)}% -> ${d0.ctr.toFixed(2)}% over 3 days`,
      });
    }
  }

  return fatigued;
}
