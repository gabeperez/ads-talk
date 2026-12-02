import type {
  AccountOption,
  BoostCandidate,
  BreakdownRow,
  CampaignDetailResponse,
  CampaignOption,
  CampaignRow,
  CostDrivers,
  CreativeRow,
  DailyPoint,
  DerivedMetrics,
  FatigueRow,
  MetricSet,
  MetricTotals,
  OrganicPost,
  ReportQuery,
  ReportResponse,
} from "./report-types.ts";
import { BRAND_COLORS, type BrandColor, type BrandOption } from "./brand-types.ts";
import { parentNameOf } from "./brands.ts";
import type { WorkspaceDB } from "./workspace-db.ts";

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const TOTAL_KEYS: Array<keyof MetricTotals> = [
  "spend",
  "impressions",
  "reach",
  "clicks",
  "linkClicks",
  "landingPageViews",
  "addToCart",
  "checkouts",
  "purchases",
  "leads",
  "registrations",
  "conversions",
  "revenue",
  "sessions",
  "videoViews",
  "thruplays",
  "organicEngagements",
];

export function emptyTotals(): MetricTotals {
  return Object.fromEntries(TOTAL_KEYS.map((k) => [k, 0])) as unknown as MetricTotals;
}

export function pickTotals(row: Record<string, unknown> | null | undefined): MetricTotals {
  const out = emptyTotals();
  if (!row) return out;
  for (const k of TOTAL_KEYS) {
    const n = Number(row[k]);
    out[k] = Number.isFinite(n) ? n : 0;
  }
  return out;
}

export function addTotals(a: MetricTotals, b: MetricTotals): MetricTotals {
  const out = emptyTotals();
  for (const k of TOTAL_KEYS) out[k] = a[k] + b[k];
  return out;
}

const ratio = (num: number, den: number, scale = 1): number =>
  den > 0 ? Math.round(((num * scale) / den) * 10_000) / 10_000 : 0;

export function deriveMetricSet(t: MetricTotals): MetricSet {
  const derived: DerivedMetrics = {
    ctr: ratio(t.clicks, t.impressions, 100),
    linkCtr: ratio(t.linkClicks, t.impressions, 100),
    cpc: ratio(t.spend, t.clicks),
    cpm: ratio(t.spend, t.impressions, 1000),
    frequency: ratio(t.impressions, t.reach),
    cpa: ratio(t.spend, t.conversions),
    costPerPurchase: ratio(t.spend, t.purchases),
    costPerLead: ratio(t.spend, t.leads),
    costPerLandingPageView: ratio(t.spend, t.landingPageViews),
    roas: ratio(t.revenue, t.spend),
    conversionRate: ratio(t.conversions, t.clicks, 100),
    landingPageViewRate: ratio(t.landingPageViews, t.linkClicks, 100),
    hookRate: ratio(t.videoViews, t.impressions, 100),
  };
  return { ...t, ...derived };
}

const DAY_MS = 86_400_000;

function shiftDate(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}
const toMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function daysInclusive(startDate: string, endDate: string): number {
  return Math.round((toMs(endDate) - toMs(startDate)) / DAY_MS) + 1;
}

export function dateList(startDate: string, endDate: string): string[] {
  const out: string[] = [];
  for (let t = toMs(startDate); t <= toMs(endDate); t += DAY_MS) out.push(toIso(t));
  return out;
}

// The equal-length window immediately before startDate.
export function previousRange(
  startDate: string,
  endDate: string,
): { startDate: string; endDate: string; label: string } {
  const days = daysInclusive(startDate, endDate);
  const prevEnd = toMs(startDate) - DAY_MS;
  const prevStart = prevEnd - (days - 1) * DAY_MS;
  return {
    startDate: toIso(prevStart),
    endDate: toIso(prevEnd),
    label: days === 1 ? "previous day" : `previous ${days} days`,
  };
}

export function zeroFillDaily(rows: Map<string, MetricTotals>, startDate: string, endDate: string): DailyPoint[] {
  return dateList(startDate, endDate).map((date) => ({ date, ...(rows.get(date) ?? emptyTotals()) }));
}

export function dayOfWeekTotals(daily: DailyPoint[]): ReportResponse["dayOfWeek"] {
  const out = Array.from({ length: 7 }, (_, dow) => ({ dow, days: 0, spend: 0, conversions: 0, clicks: 0, revenue: 0 }));
  for (const d of daily) {
    const slot = out[new Date(toMs(d.date)).getUTCDay()]!;
    slot.days++;
    slot.spend += d.spend;
    slot.conversions += d.conversions;
    slot.clicks += d.clicks;
    slot.revenue += d.revenue;
  }
  return out;
}

export const CHEAPEST_DAY_MIN_CONVERSIONS = 3;

export function dailyHighlights(daily: DailyPoint[]): ReportResponse["highlights"] {
  let peakConversionDay: ReportResponse["highlights"]["peakConversionDay"] = null;
  let cheapestCpaDay: ReportResponse["highlights"]["cheapestCpaDay"] = null;
  let peakSpendDay: ReportResponse["highlights"]["peakSpendDay"] = null;
  for (const d of daily) {
    if (d.conversions > 0 && (!peakConversionDay || d.conversions > peakConversionDay.conversions)) {
      peakConversionDay = { date: d.date, conversions: d.conversions };
    }
    if (d.conversions >= CHEAPEST_DAY_MIN_CONVERSIONS && d.spend > 0) {
      const cpa = ratio(d.spend, d.conversions);
      if (!cheapestCpaDay || cpa < cheapestCpaDay.cpa) cheapestCpaDay = { date: d.date, cpa, conversions: d.conversions };
    }
    if (d.spend > 0 && (!peakSpendDay || d.spend > peakSpendDay.spend)) peakSpendDay = { date: d.date, spend: d.spend };
  }
  return { peakConversionDay, cheapestCpaDay, peakSpendDay };
}

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------

// Conversions and revenue in the headline are ad-platform attributed (paid + organic rows).
// GA4 key events and revenue uploads would double count them, so they stay in the Web section.
const TOTALS_SQL = `
  COALESCE(SUM(dm.spend), 0) AS spend,
  COALESCE(SUM(dm.impressions), 0) AS impressions,
  COALESCE(SUM(dm.reach), 0) AS reach,
  COALESCE(SUM(dm.clicks), 0) AS clicks,
  COALESCE(SUM(dm.link_clicks), 0) AS linkClicks,
  COALESCE(SUM(dm.landing_page_views), 0) AS landingPageViews,
  COALESCE(SUM(dm.add_to_cart), 0) AS addToCart,
  COALESCE(SUM(dm.checkouts), 0) AS checkouts,
  COALESCE(SUM(dm.purchases), 0) AS purchases,
  COALESCE(SUM(dm.leads), 0) AS leads,
  COALESCE(SUM(dm.registrations), 0) AS registrations,
  COALESCE(SUM(CASE WHEN dm.source_type IN ('paid', 'organic') THEN dm.conversions ELSE 0 END), 0) AS conversions,
  COALESCE(SUM(CASE WHEN dm.source_type IN ('paid', 'organic') THEN dm.revenue ELSE 0 END), 0) AS revenue,
  COALESCE(SUM(dm.sessions), 0) AS sessions,
  COALESCE(SUM(dm.video_3s_views), 0) AS videoViews,
  COALESCE(SUM(dm.video_thruplays), 0) AS thruplays,
  COALESCE(SUM(dm.organic_likes + dm.organic_comments + dm.organic_shares + dm.organic_saves), 0) AS organicEngagements`;

interface Filter {
  sql: string; // starts with " AND ..." (workspace_id is bound by WorkspaceDB)
  params: unknown[];
}

// Selection filter for daily_metrics (alias dm). Lists go through json_each so any
// number of ids binds as one parameter (D1 caps bound parameters at 100).
export function selectionFilter(q: Pick<ReportQuery, "accountIds" | "campaignIds" | "channels">): Filter {
  let sql = "";
  const params: unknown[] = [];
  if (q.accountIds?.length) {
    sql += " AND dm.account_id IN (SELECT value FROM json_each(?))";
    params.push(JSON.stringify(q.accountIds));
  }
  if (q.channels?.length) {
    sql += " AND dm.channel IN (SELECT value FROM json_each(?))";
    params.push(JSON.stringify(q.channels));
  }
  if (q.campaignIds?.length) {
    // A campaign selection narrows paid data. Web/organic rows stay only when their
    // channel was explicitly selected.
    if (q.channels?.length) {
      sql +=
        " AND (dm.campaign_id IN (SELECT value FROM json_each(?)) OR (dm.source_type IN ('web', 'organic') AND dm.channel IN (SELECT value FROM json_each(?))))";
      params.push(JSON.stringify(q.campaignIds), JSON.stringify(q.channels));
    } else {
      sql += " AND dm.campaign_id IN (SELECT value FROM json_each(?))";
      params.push(JSON.stringify(q.campaignIds));
    }
  }
  return { sql, params };
}

type Row = Record<string, unknown>;

function sparkFrom(map: Map<string, number> | undefined, dates: string[]): number[] {
  return dates.map((d) => Math.round((map?.get(d) ?? 0) * 100) / 100);
}

function pushNested(m: Map<string, Map<string, number>>, key: string, date: string, v: number) {
  let inner = m.get(key);
  if (!inner) {
    inner = new Map();
    m.set(key, inner);
  }
  inner.set(date, (inner.get(date) ?? 0) + v);
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export interface ReportDeps {
  loadLatestSyncRuns: (
    wdb: WorkspaceDB,
  ) => Promise<Map<string, { status: string; progress: string | null }>>;
  hasLiveSync: (channel: string) => boolean;
}

export const MAX_CAMPAIGN_ROWS = 200;
export const MAX_CREATIVE_ROWS = 60;
export const MAX_BREAKDOWN_ROWS = 25;

function mediaUrl(wsId: string, key: string | null): string | null {
  return key ? `/api/w/${wsId}/media/${encodeURIComponent(key)}` : null;
}


// WorkspaceDB binds workspace_id as the first placeholder, so period CASE expressions that
// appear before WHERE use validated date literals instead of placeholders.
function dateLit(d: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error(`Invalid date ${d}`);
  return `'${d}'`;
}

interface Windows {
  cur: { startDate: string; endDate: string };
  prev: { startDate: string; endDate: string; label: string } | null;
  from: string; // earliest date queried
  dates: string[]; // current window, every day
}

function windowsFor(q: ReportQuery): Windows {
  const cur = { startDate: q.startDate, endDate: q.endDate };
  const prev = q.compare === "previous" ? previousRange(q.startDate, q.endDate) : null;
  return { cur, prev, from: prev?.startDate ?? q.startDate, dates: dateList(q.startDate, q.endDate) };
}

const PERIOD = (w: Windows) => `CASE WHEN dm.date >= ${dateLit(w.cur.startDate)} THEN 'c' ELSE 'p' END`;

async function campaignRows(wdb: WorkspaceDB, f: Filter, w: Windows, extraWhere = "", extraParams: unknown[] = []): Promise<CampaignRow[]> {
  const agg = await wdb.all<Row & { campaign_id: string; period: string }>(
    `SELECT dm.campaign_id AS campaign_id, ${PERIOD(w)} AS period, ${TOTALS_SQL}
     FROM daily_metrics dm
     WHERE dm.workspace_id = ? AND dm.source_type = 'paid' AND dm.campaign_id IS NOT NULL
       AND dm.date >= ? AND dm.date <= ?${f.sql}${extraWhere}
     GROUP BY dm.campaign_id, period`,
    w.from,
    w.cur.endDate,
    ...f.params,
    ...extraParams,
  );
  const cur = new Map<string, MetricTotals>();
  const prev = new Map<string, MetricTotals>();
  for (const r of agg) (r.period === "c" ? cur : prev).set(r.campaign_id, pickTotals(r));
  const ids = [...new Set([...cur.keys()])];
  if (ids.length === 0) return [];

  const meta = await wdb.all<{
    id: string;
    name: string;
    channel: string;
    account_id: string;
    objective: string | null;
    status: string;
    daily_budget: number | null;
    account_name: string | null;
  }>(
    `SELECT c.id, c.name, c.channel, c.account_id, c.objective, c.status, c.daily_budget,
            (SELECT cn.account_name FROM connections cn WHERE cn.workspace_id = c.workspace_id AND cn.account_id = c.account_id LIMIT 1) AS account_name
     FROM campaigns c WHERE c.workspace_id = ? AND c.id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(ids),
  );
  const metaById = new Map(meta.map((m) => [m.id, m]));

  const top = ids
    .map((id) => ({ id, t: cur.get(id)! }))
    .sort((a, b) => b.t.spend - a.t.spend || b.t.impressions - a.t.impressions)
    .slice(0, MAX_CAMPAIGN_ROWS);

  const sparkRows = await wdb.all<{ campaign_id: string; date: string; spend: number }>(
    `SELECT dm.campaign_id AS campaign_id, dm.date AS date, SUM(dm.spend) AS spend
     FROM daily_metrics dm
     WHERE dm.workspace_id = ? AND dm.source_type = 'paid' AND dm.date >= ? AND dm.date <= ?
       AND dm.campaign_id IN (SELECT value FROM json_each(?))${f.sql}${extraWhere}
     GROUP BY dm.campaign_id, dm.date`,
    w.cur.startDate,
    w.cur.endDate,
    JSON.stringify(top.map((t) => t.id)),
    ...f.params,
    ...extraParams,
  );
  const spark = new Map<string, Map<string, number>>();
  for (const r of sparkRows) pushNested(spark, r.campaign_id, r.date, Number(r.spend) || 0);

  return top.map(({ id, t }) => {
    const m = metaById.get(id);
    return {
      id,
      name: m?.name ?? id,
      channel: m?.channel ?? "",
      accountId: m?.account_id ?? "",
      accountName: m?.account_name ?? m?.account_id ?? "",
      objective: m?.objective ?? null,
      status: m?.status ?? "",
      spend: t.spend,
      dailyBudget: m?.daily_budget ?? null,
      metrics: deriveMetricSet(t),
      previous: w.prev ? deriveMetricSet(prev.get(id) ?? emptyTotals()) : null,
      spark: sparkFrom(spark.get(id), w.dates),
    };
  });
}

async function creativeRows(
  wdb: WorkspaceDB,
  f: Filter,
  w: Windows,
  wsId: string,
  limit: number,
  extraWhere = "",
  extraParams: unknown[] = [],
): Promise<CreativeRow[]> {
  const agg = await wdb.all<Row & { creative_id: string; period: string }>(
    `SELECT dm.creative_id AS creative_id, ${PERIOD(w)} AS period, ${TOTALS_SQL}
     FROM daily_metrics dm
     WHERE dm.workspace_id = ? AND dm.creative_id IS NOT NULL AND dm.date >= ? AND dm.date <= ?${f.sql}${extraWhere}
     GROUP BY dm.creative_id, period`,
    w.from,
    w.cur.endDate,
    ...f.params,
    ...extraParams,
  );
  const cur = new Map<string, MetricTotals>();
  const prev = new Map<string, MetricTotals>();
  for (const r of agg) (r.period === "c" ? cur : prev).set(r.creative_id, pickTotals(r));
  const top = [...cur.entries()]
    .sort(([, a], [, b]) => b.spend - a.spend || b.impressions - a.impressions || b.organicEngagements - a.organicEngagements)
    .slice(0, limit);
  if (top.length === 0) return [];
  const idsJson = JSON.stringify(top.map(([id]) => id));

  const [meta, links, sparkRows] = await Promise.all([
    wdb.all<{
      id: string;
      title: string;
      channel: string;
      source_type: "paid" | "organic";
      media_type: string;
      r2_thumb_key: string | null;
      landing_url: string | null;
      caption: string | null;
    }>(
      `SELECT id, title, channel, source_type, media_type, r2_thumb_key, landing_url, caption
       FROM creative_assets WHERE workspace_id = ? AND id IN (SELECT value FROM json_each(?))`,
      idsJson,
    ),
    wdb.all<{ creative_id: string; campaign_id: string; name: string }>(
      `SELECT DISTINCT dm.creative_id AS creative_id, dm.campaign_id AS campaign_id, c.name AS name
       FROM daily_metrics dm JOIN campaigns c ON c.id = dm.campaign_id AND c.workspace_id = dm.workspace_id
       WHERE dm.workspace_id = ? AND dm.date >= ? AND dm.date <= ? AND dm.creative_id IN (SELECT value FROM json_each(?))`,
      w.cur.startDate,
      w.cur.endDate,
      idsJson,
    ),
    wdb.all<{ creative_id: string; date: string; clicks: number }>(
      `SELECT dm.creative_id AS creative_id, dm.date AS date, SUM(dm.clicks) AS clicks
       FROM daily_metrics dm
       WHERE dm.workspace_id = ? AND dm.date >= ? AND dm.date <= ? AND dm.creative_id IN (SELECT value FROM json_each(?))${f.sql}${extraWhere}
       GROUP BY dm.creative_id, dm.date`,
      w.cur.startDate,
      w.cur.endDate,
      idsJson,
      ...f.params,
      ...extraParams,
    ),
  ]);
  const metaById = new Map(meta.map((m) => [m.id, m]));
  const campaignsBy = new Map<string, Array<{ id: string; name: string }>>();
  for (const l of links) {
    const list = campaignsBy.get(l.creative_id) ?? [];
    list.push({ id: l.campaign_id, name: l.name });
    campaignsBy.set(l.creative_id, list);
  }
  const spark = new Map<string, Map<string, number>>();
  for (const r of sparkRows) pushNested(spark, r.creative_id, r.date, Number(r.clicks) || 0);

  return top.map(([id, t]) => {
    const m = metaById.get(id);
    const camps = campaignsBy.get(id) ?? [];
    return {
      id,
      title: m?.title ?? id,
      channel: m?.channel ?? "",
      sourceType: m?.source_type ?? "paid",
      mediaType: m?.media_type ?? "image",
      thumbUrl: mediaUrl(wsId, m?.r2_thumb_key ?? null),
      landingUrl: m?.landing_url ?? null,
      caption: m?.caption ?? null,
      campaignIds: camps.map((c) => c.id),
      campaignNames: camps.map((c) => c.name),
      metrics: deriveMetricSet(t),
      previous: w.prev ? deriveMetricSet(prev.get(id) ?? emptyTotals()) : null,
      spark: sparkFrom(spark.get(id), w.dates),
    };
  });
}

async function dailySeries(
  wdb: WorkspaceDB,
  f: Filter,
  w: Windows,
  extraWhere = "",
  extraParams: unknown[] = [],
): Promise<{ byDateChannel: Array<Row & { date: string; channel: string }>; cur: Map<string, MetricTotals>; prev: Map<string, MetricTotals> }> {
  const rows = await wdb.all<Row & { date: string; channel: string }>(
    `SELECT dm.date AS date, dm.channel AS channel, ${TOTALS_SQL}
     FROM daily_metrics dm
     WHERE dm.workspace_id = ? AND dm.date >= ? AND dm.date <= ?${f.sql}${extraWhere}
     GROUP BY dm.date, dm.channel`,
    w.from,
    w.cur.endDate,
    ...f.params,
    ...extraParams,
  );
  const cur = new Map<string, MetricTotals>();
  const prev = new Map<string, MetricTotals>();
  for (const r of rows) {
    const target = r.date >= w.cur.startDate ? cur : prev;
    target.set(r.date, addTotals(target.get(r.date) ?? emptyTotals(), pickTotals(r)));
  }
  return { byDateChannel: rows, cur, prev };
}

function sumMap(m: Map<string, MetricTotals>): MetricTotals {
  let t = emptyTotals();
  for (const v of m.values()) t = addTotals(t, v);
  return t;
}

// Brand selection expands to the brands' account ids, intersected with any explicit
// account selection. A brand with no accounts selects nothing.
export async function resolveBrandSelection(wdb: WorkspaceDB, q: ReportQuery): Promise<ReportQuery> {
  if (!q.brandIds?.length) return q;
  const rows = await wdb.all<{ account_id: string }>(
    `SELECT DISTINCT account_id FROM connections
     WHERE workspace_id = ? AND brand_id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(q.brandIds),
  );
  let ids = rows.map((r) => r.account_id);
  if (q.accountIds?.length) ids = ids.filter((id) => q.accountIds!.includes(id));
  return { ...q, accountIds: ids.length > 0 ? ids : [NO_MATCH_ACCOUNT] };
}
const NO_MATCH_ACCOUNT = "__no_matching_account__";

export async function buildReport(wdb: WorkspaceDB, requested: ReportQuery, deps: ReportDeps): Promise<ReportResponse> {
  const q = await resolveBrandSelection(wdb, requested);
  const ws = await wdb.getWorkspace();
  const w = windowsFor(q);
  const f = selectionFilter(q);
  const wsId = wdb.workspaceId;

  const [series, campaigns, creatives, connections, latestRuns] = await Promise.all([
    dailySeries(wdb, f, w),
    campaignRows(wdb, f, w),
    creativeRows(wdb, f, w, wsId, MAX_CREATIVE_ROWS),
    wdb.all<{
      id: string;
      channel: string;
      account_id: string;
      account_name: string;
      status: string;
      last_synced_at: string | null;
      last_error: string | null;
      brand_id: string | null;
      brand_name: string | null;
      brand_color: string | null;
      metadata_json: string | null;
    }>(
      `SELECT cn.id, cn.channel, cn.account_id, cn.account_name, cn.status, cn.last_synced_at, cn.last_error,
              cn.brand_id, b.name AS brand_name, b.color AS brand_color, cn.metadata_json
       FROM connections cn LEFT JOIN brands b ON b.id = cn.brand_id AND b.workspace_id = cn.workspace_id
       WHERE cn.workspace_id = ? ORDER BY cn.created_at ASC`,
    ),
    deps.loadLatestSyncRuns(wdb),
  ]);

  // Picker options ignore the account/campaign selection so every choice stays visible.
  const [accountSpend, campaignOpts, byAccountRows, breakdownRows, webRows, organicRows, monthRow, currencyRow] =
    await Promise.all([
      wdb.all<{ account_id: string; channel: string; spend: number }>(
        `SELECT dm.account_id AS account_id, dm.channel AS channel, SUM(dm.spend) AS spend
         FROM daily_metrics dm WHERE dm.workspace_id = ? AND dm.date >= ? AND dm.date <= ?
         GROUP BY dm.account_id, dm.channel`,
        w.cur.startDate,
        w.cur.endDate,
      ),
      wdb.all<{ id: string; name: string; channel: string; account_id: string; objective: string | null; status: string; spend: number | null }>(
        `SELECT c.id, c.name, c.channel, c.account_id, c.objective, c.status, s.spend
         FROM campaigns c
         LEFT JOIN (
           SELECT dm.campaign_id, SUM(dm.spend) AS spend FROM daily_metrics dm
           WHERE dm.workspace_id = ?1 AND dm.source_type = 'paid' AND dm.date >= ?2 AND dm.date <= ?3
           GROUP BY dm.campaign_id
         ) s ON s.campaign_id = c.id
         WHERE c.workspace_id = ?1 AND c.channel NOT IN ('ga4')
           ${q.accountIds?.length ? "AND c.account_id IN (SELECT value FROM json_each(?4))" : ""}
           AND (COALESCE(s.spend, 0) > 0 OR UPPER(c.status) IN ('ACTIVE', 'ENABLED', 'ENABLE'))
         ORDER BY COALESCE(s.spend, 0) DESC, c.name ASC
         LIMIT 500`,
        w.cur.startDate,
        w.cur.endDate,
        ...(q.accountIds?.length ? [JSON.stringify(q.accountIds)] : []),
      ),
      wdb.all<Row & { account_id: string; channel: string }>(
        `SELECT dm.account_id AS account_id, dm.channel AS channel, ${TOTALS_SQL}
         FROM daily_metrics dm WHERE dm.workspace_id = ? AND dm.date >= ? AND dm.date <= ?${f.sql}
         GROUP BY dm.account_id, dm.channel ORDER BY spend DESC`,
        w.cur.startDate,
        w.cur.endDate,
        ...f.params,
      ),
      loadBreakdowns(wdb, q, w),
      q.campaignIds?.length && !q.channels?.includes("ga4")
        ? Promise.resolve([] as Array<Row & { group_name: string }>)
        : wdb.all<Row & { group_name: string }>(
            `SELECT COALESCE(c.name, '(other)') AS group_name,
                    SUM(dm.sessions) AS sessions, SUM(dm.conversions) AS conversions, SUM(dm.revenue) AS revenue
             FROM daily_metrics dm LEFT JOIN campaigns c ON c.id = dm.campaign_id AND c.workspace_id = dm.workspace_id
             WHERE dm.workspace_id = ? AND dm.source_type = 'web' AND dm.date >= ? AND dm.date <= ?${selectionFilter({ accountIds: q.accountIds, channels: q.channels }).sql}
             GROUP BY group_name ORDER BY sessions DESC LIMIT 25`,
            w.cur.startDate,
            w.cur.endDate,
            ...selectionFilter({ accountIds: q.accountIds, channels: q.channels }).params,
          ),
      q.campaignIds?.length && !q.channels?.length
        ? Promise.resolve([] as Array<Row & { channel: string }>)
        : wdb.all<Row & { channel: string }>(
            `SELECT dm.channel AS channel, COUNT(DISTINCT dm.creative_id) AS posts, SUM(dm.impressions) AS impressions,
                    SUM(dm.reach) AS reach,
                    SUM(dm.organic_likes + dm.organic_comments + dm.organic_shares + dm.organic_saves) AS engagements
             FROM daily_metrics dm
             WHERE dm.workspace_id = ? AND dm.source_type = 'organic' AND dm.date >= ? AND dm.date <= ?${selectionFilter({ accountIds: q.accountIds, channels: q.channels }).sql}
             GROUP BY dm.channel ORDER BY engagements DESC`,
            w.cur.startDate,
            w.cur.endDate,
            ...selectionFilter({ accountIds: q.accountIds, channels: q.channels }).params,
          ),
      wdb.first<{ spend: number }>(
        `SELECT COALESCE(SUM(dm.spend), 0) AS spend FROM daily_metrics dm
         WHERE dm.workspace_id = ? AND dm.date >= ? AND dm.date <= ?${f.sql}`,
        `${q.endDate.slice(0, 7)}-01`,
        q.endDate,
        ...f.params,
      ),
      wdb.first<{ n: number; currencies: string | null }>(
        `SELECT COUNT(*) AS n, GROUP_CONCAT(DISTINCT dm.currency) AS currencies FROM daily_metrics dm
         WHERE dm.workspace_id = ? AND dm.date >= ? AND dm.date <= ? AND dm.currency <> ?${f.sql}`,
        w.cur.startDate,
        w.cur.endDate,
        ws.currency,
        ...f.params,
      ),
    ]);

  const daily = zeroFillDaily(series.cur, w.cur.startDate, w.cur.endDate);
  const previousDaily = w.prev ? zeroFillDaily(series.prev, w.prev.startDate, w.prev.endDate) : null;
  const totalsRaw = sumMap(series.cur);
  const totals = deriveMetricSet(totalsRaw);
  const previous = w.prev ? deriveMetricSet(sumMap(series.prev)) : null;

  // By channel, current and previous.
  const chCur = new Map<string, MetricTotals>();
  const chPrev = new Map<string, MetricTotals>();
  for (const r of series.byDateChannel) {
    const target = r.date >= w.cur.startDate ? chCur : chPrev;
    target.set(r.channel, addTotals(target.get(r.channel) ?? emptyTotals(), pickTotals(r)));
  }
  const byChannel = [...chCur.entries()]
    .sort(([, a], [, b]) => b.spend - a.spend || b.sessions - a.sessions)
    .map(([channel, t]) => ({
      channel,
      metrics: deriveMetricSet(t),
      previous: w.prev ? deriveMetricSet(chPrev.get(channel) ?? emptyTotals()) : null,
    }));

  const nameByAccount = new Map(connections.map((c) => [`${c.channel}|${c.account_id}`, c.account_name]));
  const anyNameByAccount = new Map(connections.map((c) => [c.account_id, c.account_name]));
  const byAccount = byAccountRows.map((r) => ({
    accountId: r.account_id,
    accountName: nameByAccount.get(`${r.channel}|${r.account_id}`) ?? anyNameByAccount.get(r.account_id) ?? r.account_id,
    channel: r.channel,
    metrics: deriveMetricSet(pickTotals(r)),
  }));

  const spendByAccount = new Map<string, number>();
  for (const r of accountSpend) spendByAccount.set(`${r.channel}|${r.account_id}`, Number(r.spend) || 0);
  const accounts: AccountOption[] = connections.map((c) => {
    const run = latestRuns.get(c.id);
    return {
      connectionId: c.id,
      brandId: c.brand_name ? c.brand_id : null,
      brandName: c.brand_name,
      parentName: parentNameOf(c.metadata_json),
      accountId: c.account_id,
      accountName: c.account_name,
      channel: c.channel,
      liveSync: deps.hasLiveSync(c.channel),
      status: c.status,
      syncStatus: run?.status ?? null,
      syncProgress: run?.progress ?? null,
      lastSyncedAt: c.last_synced_at,
      lastError: c.last_error,
      spend: spendByAccount.get(`${c.channel}|${c.account_id}`) ?? 0,
    };
  });
  const brandMap = new Map<string, BrandOption>();
  for (const c of connections) {
    if (!c.brand_id || !c.brand_name) continue;
    const b = brandMap.get(c.brand_id) ?? {
      id: c.brand_id,
      name: c.brand_name,
      color: (BRAND_COLORS as readonly string[]).includes(c.brand_color ?? "") ? (c.brand_color as BrandColor) : "teal",
      accountIds: [],
      spend: 0,
    };
    if (!b.accountIds.includes(c.account_id)) b.accountIds.push(c.account_id);
    b.spend += spendByAccount.get(`${c.channel}|${c.account_id}`) ?? 0;
    brandMap.set(c.brand_id, b);
  }
  const brandOptions = [...brandMap.values()]
    .map((b) => ({ ...b, spend: Math.round(b.spend * 100) / 100 }))
    .sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name));

  const campaignOptions: CampaignOption[] = campaignOpts.map((c) => ({
    id: c.id,
    name: c.name,
    channel: c.channel,
    accountId: c.account_id,
    objective: c.objective,
    status: c.status,
    spend: Number(c.spend) || 0,
  }));

  // Freshness covers the accounts in the selection (all when none selected).
  const selectedAccounts = q.accountIds?.length ? accounts.filter((a) => q.accountIds!.includes(a.accountId)) : accounts;
  const live = selectedAccounts.filter((a) => a.liveSync);
  const syncTimes = live.map((a) => a.lastSyncedAt).filter((t): t is string => Boolean(t)).sort();
  const datesWithData = daily.filter((d) => d.spend > 0 || d.impressions > 0 || d.sessions > 0 || d.organicEngagements > 0);
  const freshness: ReportResponse["freshness"] = {
    oldestSyncAt: syncTimes[0] ?? null,
    newestDataDate: datesWithData.at(-1)?.date ?? null,
    syncingCount: live.filter((a) => a.syncStatus === "queued" || a.syncStatus === "running").length,
    failedAccounts: live
      .filter((a) => a.syncStatus === "failed" || a.status === "needs_reauth" || a.status === "error")
      .map((a) => ({ accountName: a.accountName, error: a.lastError ?? "Last sync failed" })),
  };

  const notes: string[] = [];
  if (totals.reach > 0) {
    notes.push("Reach is added up across days and ads, so it is an upper bound on unique people reached.");
  }
  if (currencyRow && Number(currencyRow.n) > 0) {
    notes.push(
      `${Number(currencyRow.n)} rows could not be converted to ${ws.currency} (${currencyRow.currencies ?? "other currency"}) and are counted at their original amounts.`,
    );
  }
  if (q.campaignIds?.length) {
    notes.push("Audience breakdowns are account level, so they do not narrow to the selected campaigns.");
  }
  if (webRows.length > 0) {
    notes.push("Conversions and revenue are what the ad platforms attribute. GA4 key events are shown under Web.");
  }

  const daysInMonth = new Date(Date.UTC(Number(q.endDate.slice(0, 4)), Number(q.endDate.slice(5, 7)), 0)).getUTCDate();
  const daysElapsed = Number(q.endDate.slice(8, 10));
  const monthSpend = Number(monthRow?.spend) || 0;

  const webSessions = webRows.reduce((s, r) => s + (Number(r.sessions) || 0), 0);
  const web: ReportResponse["web"] = {
    hasData: webRows.length > 0,
    totals: {
      sessions: webSessions,
      conversions: webRows.reduce((s, r) => s + (Number(r.conversions) || 0), 0),
      revenue: webRows.reduce((s, r) => s + (Number(r.revenue) || 0), 0),
    },
    byChannelGroup: webRows.map((r) => ({
      group: r.group_name,
      sessions: Number(r.sessions) || 0,
      conversions: Number(r.conversions) || 0,
      revenue: Number(r.revenue) || 0,
      share: ratio(Number(r.sessions) || 0, webSessions, 100),
    })),
  };

  const organic: ReportResponse["organic"] = {
    hasData: organicRows.length > 0,
    byChannel: organicRows.map((r) => {
      const impressions = Number(r.impressions) || 0;
      const engagements = Number(r.engagements) || 0;
      return {
        channel: r.channel,
        posts: Number(r.posts) || 0,
        impressions,
        engagements,
        engagementRate: ratio(engagements, Math.max(impressions, Number(r.reach) || 0), 100),
      };
    }),
  };

  return {
    query: requested,
    currency: ws.currency,
    dateRange: { startDate: q.startDate, endDate: q.endDate, days: w.dates.length },
    compareRange: w.prev,
    generatedAt: new Date().toISOString(),
    freshness,
    notes,
    options: { accounts, campaigns: campaignOptions, brands: brandOptions },
    totals,
    previous,
    budget: {
      monthlyTarget: ws.monthly_budget_target ?? null,
      month: q.endDate.slice(0, 7),
      monthSpend,
      daysElapsed,
      daysInMonth,
      projectedMonthSpend: daysElapsed > 0 ? Math.round((monthSpend / daysElapsed) * daysInMonth * 100) / 100 : 0,
    },
    targets: { cpa: ws.target_cpa ?? null, roas: ws.target_roas ?? null },
    daily,
    previousDaily,
    byChannel,
    byAccount,
    campaigns,
    creatives,
    breakdowns: breakdownRows,
    dayOfWeek: dayOfWeekTotals(daily),
    highlights: dailyHighlights(daily),
    web,
    organic,
    organicPosts: q.campaignIds?.length && !q.channels?.length ? [] : await loadOrganicPosts(wdb, q, w, wsId),
    costDrivers: buildCostDrivers(totals, previous, campaigns),
    fatigue: await detectFatigue(wdb, f, q.endDate),
    boostCandidates: pickBoostCandidates(creatives),
    pendingApprovalCount: Number(
      (
        await wdb.first<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM campaign_plans WHERE workspace_id = ? AND status = 'pending_approval'`,
        )
      )?.cnt ?? 0,
    ),
  };
}

const pctChange = (now: number, before: number) =>
  before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : 0;

export function buildCostDrivers(
  cur: MetricSet,
  prev: MetricSet | null,
  campaigns: CampaignRow[],
): CostDrivers | null {
  if (!prev || cur.conversions <= 0 || prev.conversions <= 0 || cur.impressions <= 0 || prev.impressions <= 0) return null;
  const deltas = {
    spendPct: pctChange(cur.spend, prev.spend),
    cpaPct: pctChange(cur.cpa, prev.cpa),
    cpmPct: pctChange(cur.cpm, prev.cpm),
    ctrPct: pctChange(cur.ctr, prev.ctr),
    cvrPct: pctChange(cur.conversionRate, prev.conversionRate),
  };
  // A higher CPM raises CPA; higher CTR or CVR lowers it.
  const drivers: CostDrivers["drivers"] = [
    { key: "cpm" as const, label: "Cost per 1,000 impressions (auction prices)", impactPct: deltas.cpmPct },
    { key: "ctr" as const, label: "Click rate (how well the ads earn clicks)", impactPct: -deltas.ctrPct },
    { key: "cvr" as const, label: "Conversion rate (landing page and offer)", impactPct: -deltas.cvrPct },
  ].sort((a, b) => Math.abs(b.impactPct) - Math.abs(a.impactPct));
  const movers = campaigns
    .filter((c) => c.previous && c.metrics.conversions > 0 && c.previous.conversions > 0)
    .map((c) => ({
      campaignId: c.id,
      name: c.name,
      channel: c.channel,
      spend: c.metrics.spend,
      cpa: c.metrics.cpa,
      cpaDeltaPct: pctChange(c.metrics.cpa, c.previous!.cpa),
    }))
    .sort((a, b) => Math.abs(b.cpaDeltaPct) - Math.abs(a.cpaDeltaPct))
    .slice(0, 5);
  return { deltas, drivers, movers };
}

// Paid ads whose frequency rose and click rate fell for 3 straight days ending on or before
// endDate, within the selection. Looks back 7 days so a gap day does not hide it.
async function detectFatigue(wdb: WorkspaceDB, f: Filter, endDate: string): Promise<FatigueRow[]> {
  const from = shiftDate(endDate, -6);
  const rows = await wdb.all<{
    creative_id: string;
    title: string;
    channel: string;
    date: string;
    impressions: number;
    clicks: number;
    spend: number;
    frequency: number;
  }>(
    `SELECT dm.creative_id AS creative_id, ca.title AS title, dm.channel AS channel, dm.date AS date,
            SUM(dm.impressions) AS impressions, SUM(dm.clicks) AS clicks, SUM(dm.spend) AS spend,
            MAX(dm.frequency) AS frequency
     FROM daily_metrics dm
     JOIN creative_assets ca ON ca.id = dm.creative_id AND ca.workspace_id = dm.workspace_id
     WHERE dm.workspace_id = ? AND dm.source_type = 'paid' AND dm.creative_id IS NOT NULL
       AND dm.date >= ? AND dm.date <= ?${f.sql}
     GROUP BY dm.creative_id, dm.date
     ORDER BY dm.creative_id, dm.date DESC`,
    from,
    endDate,
    ...f.params,
  );
  const byCreative = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = byCreative.get(r.creative_id) ?? [];
    if (list.length < 3) list.push(r);
    byCreative.set(r.creative_id, list);
  }
  const out: FatigueRow[] = [];
  for (const [creativeId, days] of byCreative) {
    const [d0, d1, d2] = days;
    if (!d0 || !d1 || !d2) continue;
    const ctr = (d: typeof d0) => (Number(d.impressions) > 0 ? (Number(d.clicks) * 100) / Number(d.impressions) : 0);
    const f0 = Number(d0.frequency), f1 = Number(d1.frequency), f2 = Number(d2.frequency);
    const c0 = ctr(d0), c1 = ctr(d1), c2 = ctr(d2);
    if (f0 > f1 && f1 > f2 && f0 >= 2.5 && c0 < c1 && c1 < c2) {
      out.push({
        creativeId,
        title: d0.title,
        channel: d0.channel,
        latestFrequency: Math.round(f0 * 100) / 100,
        latestCtr: Math.round(c0 * 100) / 100,
        threeDaySpend: Math.round((Number(d0.spend) + Number(d1.spend) + Number(d2.spend)) * 100) / 100,
        reason: `Frequency rose from ${f2.toFixed(1)} to ${f0.toFixed(1)} while click rate fell from ${c2.toFixed(2)}% to ${c0.toFixed(2)}% over 3 days.`,
      });
    }
  }
  return out.sort((a, b) => b.threeDaySpend - a.threeDaySpend).slice(0, 10);
}

// Organic posts with no paid spend whose engagement rate stands out: at least 1.2x the
// median of the selection's organic posts, and never below 4%.
export function pickBoostCandidates(creatives: CreativeRow[]): BoostCandidate[] {
  const organic = creatives
    .filter((c) => c.sourceType === "organic" && c.metrics.spend === 0)
    .map((c) => {
      const base = Math.max(c.metrics.impressions, c.metrics.reach);
      return { c, rate: base > 0 ? (c.metrics.organicEngagements * 100) / base : 0 };
    })
    .filter((x) => x.rate > 0);
  if (organic.length === 0) return [];
  const sorted = organic.map((x) => x.rate).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  const threshold = organic.length < 3 ? 4 : Math.max(median * 1.2, 4);
  return organic
    .filter((x) => x.rate >= threshold)
    .sort((a, b) => b.rate - a.rate)
    .slice(0, 5)
    .map(({ c, rate }) => ({
      creativeId: c.id,
      title: c.title,
      channel: c.channel,
      engagementRate: Math.round(rate * 100) / 100,
      impressions: c.metrics.impressions,
      thumbUrl: c.thumbUrl,
    }));
}

async function loadBreakdowns(wdb: WorkspaceDB, q: ReportQuery, w: Windows): Promise<ReportResponse["breakdowns"]> {
  let sql = "";
  const params: unknown[] = [];
  if (q.accountIds?.length) {
    sql += " AND ab.account_id IN (SELECT value FROM json_each(?))";
    params.push(JSON.stringify(q.accountIds));
  }
  if (q.channels?.length) {
    sql += " AND ab.channel IN (SELECT value FROM json_each(?))";
    params.push(JSON.stringify(q.channels));
  }
  const rows = await wdb.all<{
    dimension_type: string;
    value: string;
    spend: number;
    impressions: number;
    clicks: number;
    conversions: number;
    revenue: number;
  }>(
    `SELECT ab.dimension_type AS dimension_type, ab.dimension_value AS value,
            SUM(ab.spend) AS spend, SUM(ab.impressions) AS impressions, SUM(ab.clicks) AS clicks,
            SUM(ab.conversions) AS conversions, SUM(ab.revenue) AS revenue
     FROM audience_breakdowns ab
     WHERE ab.workspace_id = ? AND ab.date >= ? AND ab.date <= ?
       AND ab.dimension_type IN ('geo', 'age_gender', 'placement')${sql}
     GROUP BY ab.dimension_type, ab.dimension_value
     ORDER BY spend DESC, impressions DESC`,
    w.cur.startDate,
    w.cur.endDate,
    ...params,
  );
  const out: ReportResponse["breakdowns"] = { geo: [], ageGender: [], placement: [] };
  for (const r of rows) {
    const key = r.dimension_type === "geo" ? "geo" : r.dimension_type === "age_gender" ? "ageGender" : "placement";
    if (out[key].length >= MAX_BREAKDOWN_ROWS) continue;
    const spend = Number(r.spend) || 0;
    const impressions = Number(r.impressions) || 0;
    const clicks = Number(r.clicks) || 0;
    const conversions = Number(r.conversions) || 0;
    const row: BreakdownRow = {
      value: r.value,
      spend,
      impressions,
      clicks,
      conversions,
      revenue: Number(r.revenue) || 0,
      ctr: ratio(clicks, impressions, 100),
      cpa: ratio(spend, conversions),
    };
    out[key].push(row);
  }
  return out;
}

export async function buildCampaignDetail(
  wdb: WorkspaceDB,
  campaignId: string,
  q: Pick<ReportQuery, "startDate" | "endDate" | "compare">,
): Promise<CampaignDetailResponse | null> {
  const query: ReportQuery = { ...q, campaignIds: [campaignId] };
  const w = windowsFor(query);
  const f = selectionFilter(query);
  const [rows, creatives, series, groups] = await Promise.all([
    campaignRows(wdb, f, w),
    creativeRows(wdb, f, w, wdb.workspaceId, 100),
    dailySeries(wdb, f, w),
    wdb.all<Row & { ad_group_id: string; name: string | null; status: string | null }>(
      `SELECT dm.ad_group_id AS ad_group_id, ag.name AS name, ag.status AS status, ${TOTALS_SQL}
       FROM daily_metrics dm LEFT JOIN ad_groups ag ON ag.id = dm.ad_group_id AND ag.workspace_id = dm.workspace_id
       WHERE dm.workspace_id = ? AND dm.campaign_id = ? AND dm.ad_group_id IS NOT NULL AND dm.date >= ? AND dm.date <= ?
       GROUP BY dm.ad_group_id, ag.name, ag.status ORDER BY spend DESC`,
      campaignId,
      w.cur.startDate,
      w.cur.endDate,
    ),
  ]);
  let campaign = rows[0];
  if (!campaign) {
    // A campaign with no spend in range still opens, with zero metrics.
    const c = await wdb.first<{
      id: string;
      name: string;
      channel: string;
      account_id: string;
      objective: string | null;
      status: string;
      daily_budget: number | null;
    }>(`SELECT id, name, channel, account_id, objective, status, daily_budget FROM campaigns WHERE workspace_id = ? AND id = ?`, campaignId);
    if (!c) return null;
    campaign = {
      id: c.id,
      name: c.name,
      channel: c.channel,
      accountId: c.account_id,
      accountName: c.account_id,
      objective: c.objective,
      status: c.status,
      spend: 0,
      dailyBudget: c.daily_budget,
      metrics: deriveMetricSet(emptyTotals()),
      previous: w.prev ? deriveMetricSet(emptyTotals()) : null,
      spark: w.dates.map(() => 0),
    };
  }
  return {
    campaign,
    adGroups: groups.map((g) => ({
      id: g.ad_group_id,
      name: g.name ?? g.ad_group_id,
      status: g.status ?? "",
      metrics: deriveMetricSet(pickTotals(g)),
    })),
    creatives,
    daily: zeroFillDaily(series.cur, w.cur.startDate, w.cur.endDate),
    breakdownsNote: "Audience breakdowns are reported per account, not per campaign.",
  };
}

async function loadOrganicPosts(wdb: WorkspaceDB, q: ReportQuery, w: Windows, wsId: string): Promise<OrganicPost[]> {
  const sel = selectionFilter({ accountIds: q.accountIds, channels: q.channels });
  const rows = await wdb.all<{
    creative_id: string;
    channel: string;
    published: string;
    impressions: number;
    reach: number;
    likes: number;
    comments: number;
    shares: number;
    saves: number;
    title: string;
    caption: string | null;
    media_type: string;
    r2_thumb_key: string | null;
    landing_url: string | null;
  }>(
    `SELECT dm.creative_id AS creative_id, dm.channel AS channel, MIN(dm.date) AS published,
            SUM(dm.impressions) AS impressions, SUM(dm.reach) AS reach,
            SUM(dm.organic_likes) AS likes, SUM(dm.organic_comments) AS comments,
            SUM(dm.organic_shares) AS shares, SUM(dm.organic_saves) AS saves,
            ca.title AS title, ca.caption AS caption, ca.media_type AS media_type,
            ca.r2_thumb_key AS r2_thumb_key, ca.landing_url AS landing_url
     FROM daily_metrics dm
     JOIN creative_assets ca ON ca.id = dm.creative_id AND ca.workspace_id = dm.workspace_id
     WHERE dm.workspace_id = ? AND dm.source_type = 'organic' AND dm.creative_id IS NOT NULL
       AND dm.date >= ? AND dm.date <= ?${sel.sql}
     GROUP BY dm.creative_id
     ORDER BY (SUM(dm.organic_likes) + SUM(dm.organic_comments) + SUM(dm.organic_shares) + SUM(dm.organic_saves)) DESC,
              published DESC
     LIMIT 60`,
    w.cur.startDate,
    w.cur.endDate,
    ...sel.params,
  );
  return rows.map((r) => {
    const impressions = Number(r.impressions) || 0;
    const reach = Number(r.reach) || 0;
    const likes = Number(r.likes) || 0;
    const comments = Number(r.comments) || 0;
    const shares = Number(r.shares) || 0;
    const saves = Number(r.saves) || 0;
    const engagements = likes + comments + shares + saves;
    return {
      creativeId: r.creative_id,
      channel: r.channel,
      title: r.title,
      caption: r.caption,
      mediaType: r.media_type,
      publishedDate: r.published,
      impressions,
      reach,
      likes,
      comments,
      shares,
      saves,
      engagements,
      engagementRate: ratio(engagements, Math.max(impressions, reach), 100),
      thumbUrl: mediaUrl(wsId, r.r2_thumb_key),
      permalink: r.landing_url,
    };
  });
}
