import { createId, sha256Hex } from "../core/crypto.ts";
import type { ChannelId } from "../core/types.ts";
import type { WorkspaceDB } from "../core/workspace-db.ts";
import { convertToWorkspaceCurrency, type loadDailyRates } from "./fx.ts";

// Persistence helpers shared by every channel adapter. All writes are idempotent:
// re-running a sync for the same window updates rows in place.

export type SourceType = "paid" | "organic" | "web" | "revenue";

export interface MetricInput {
  date: string; // YYYY-MM-DD
  channel: ChannelId | string;
  sourceType: SourceType;
  accountId: string;
  campaignId?: string | null; // internal campaigns.id
  adGroupId?: string | null; // internal ad_groups.id
  creativeId?: string | null; // internal creative_assets.id
  attributionWindow: string;
  currency: string;
  spend?: number;
  impressions?: number;
  reach?: number;
  clicks?: number;
  video3sViews?: number;
  videoThruplays?: number;
  conversions?: number;
  revenue?: number;
  organicLikes?: number;
  organicComments?: number;
  organicShares?: number;
  organicSaves?: number;
  sessions?: number;
  frequency?: number;
  // Funnel steps (0 when the platform does not report them).
  linkClicks?: number;
  landingPageViews?: number;
  addToCart?: number;
  checkouts?: number;
  purchases?: number;
  leads?: number;
  registrations?: number;
  // Set by upsertMetrics after FX conversion; adapters leave these empty.
  nativeCurrency?: string;
  nativeSpend?: number;
  nativeRevenue?: number;
  fxRate?: number;
}

const METRIC_UPDATE_COLS = [
  "native_currency",
  "native_spend",
  "native_revenue",
  "fx_rate",
  "currency",
  "spend",
  "impressions",
  "reach",
  "clicks",
  "video_3s_views",
  "video_thruplays",
  "conversions",
  "revenue",
  "organic_likes",
  "organic_comments",
  "organic_shares",
  "organic_saves",
  "sessions",
  "frequency",
  "link_clicks",
  "landing_page_views",
  "add_to_cart",
  "checkouts",
  "purchases",
  "leads",
  "registrations",
];

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function metricRowKey(m: MetricInput): string {
  return [
    m.date,
    m.channel,
    m.sourceType,
    m.accountId,
    m.campaignId ?? "",
    m.adGroupId ?? "",
    m.creativeId ?? "",
    m.attributionWindow,
  ].join("|");
}

export function toMetricRow(m: MetricInput): Record<string, unknown> {
  return {
    id: createId("met"),
    row_key: metricRowKey(m),
    date: m.date,
    channel: m.channel,
    source_type: m.sourceType,
    account_id: m.accountId,
    campaign_id: m.campaignId ?? null,
    ad_group_id: m.adGroupId ?? null,
    creative_id: m.creativeId ?? null,
    attribution_window: m.attributionWindow,
    currency: m.currency,
    spend: num(m.spend),
    impressions: Math.round(num(m.impressions)),
    reach: Math.round(num(m.reach)),
    clicks: Math.round(num(m.clicks)),
    video_3s_views: Math.round(num(m.video3sViews)),
    video_thruplays: Math.round(num(m.videoThruplays)),
    conversions: num(m.conversions),
    revenue: num(m.revenue),
    organic_likes: Math.round(num(m.organicLikes)),
    organic_comments: Math.round(num(m.organicComments)),
    organic_shares: Math.round(num(m.organicShares)),
    organic_saves: Math.round(num(m.organicSaves)),
    sessions: Math.round(num(m.sessions)),
    frequency: num(m.frequency),
    link_clicks: Math.round(num(m.linkClicks)),
    landing_page_views: Math.round(num(m.landingPageViews)),
    add_to_cart: num(m.addToCart),
    checkouts: num(m.checkouts),
    purchases: num(m.purchases),
    leads: num(m.leads),
    registrations: num(m.registrations),
    native_currency: m.nativeCurrency ?? m.currency,
    native_spend: m.nativeSpend ?? num(m.spend),
    native_revenue: m.nativeRevenue ?? num(m.revenue),
    fx_rate: m.fxRate ?? 1,
  };
}

// Rows sharing a row_key inside one batch are summed first (e.g. two report rows for the
// same ad/day), so the final upsert writes the total instead of the last row.
export function mergeMetricInputs(inputs: MetricInput[]): MetricInput[] {
  const byKey = new Map<string, MetricInput>();
  const additive: Array<keyof MetricInput> = [
    "spend",
    "impressions",
    "reach",
    "clicks",
    "video3sViews",
    "videoThruplays",
    "conversions",
    "revenue",
    "organicLikes",
    "organicComments",
    "organicShares",
    "organicSaves",
    "sessions",
    "linkClicks",
    "landingPageViews",
    "addToCart",
    "checkouts",
    "purchases",
    "leads",
    "registrations",
  ];
  for (const m of inputs) {
    const key = metricRowKey(m);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...m });
      continue;
    }
    for (const f of additive) {
      (prev as unknown as Record<string, number>)[f] = num(prev[f]) + num(m[f]);
    }
    prev.frequency = Math.max(num(prev.frequency), num(m.frequency));
  }
  return [...byKey.values()];
}

export interface UpsertOptions {
  // Called with currencies that could not be converted (rows kept in native currency).
  onUnconverted?: (currencies: string[]) => void;
  rateLoader?: typeof loadDailyRates;
}

// Converts money to the workspace currency at each day's rate, then upserts.
export async function upsertMetrics(wdb: WorkspaceDB, inputs: MetricInput[], opts: UpsertOptions = {}): Promise<number> {
  if (inputs.length === 0) return 0;
  const merged = mergeMetricInputs(inputs);
  const ws = await wdb.getWorkspace();
  const { rows, unconverted } = await convertToWorkspaceCurrency(merged, ws.currency, opts.rateLoader);
  if (unconverted.length > 0) {
    opts.onUnconverted?.(unconverted);
    console.warn(JSON.stringify({ level: "warn", message: "fx conversion unavailable", currencies: unconverted }));
  }
  return wdb.upsertRows("daily_metrics", rows.map(toMetricRow), ["row_key"], METRIC_UPDATE_COLS);
}

export interface BreakdownInput {
  date: string;
  channel: ChannelId | string;
  accountId: string;
  dimensionType: "placement" | "geo" | "age_gender" | "targeting" | "landing_page";
  dimensionValue: string;
  spend?: number;
  impressions?: number;
  clicks?: number;
  conversions?: number;
  revenue?: number;
  frequency?: number;
  // Currency the platform reported money in; defaults to the workspace currency.
  currency?: string;
}

export async function upsertBreakdowns(
  wdb: WorkspaceDB,
  inputs: BreakdownInput[],
  opts: UpsertOptions = {},
): Promise<number> {
  if (inputs.length === 0) return 0;
  const ws = await wdb.getWorkspace();
  const converted = await convertToWorkspaceCurrency(
    inputs.map((b) => ({ ...b, currency: b.currency ?? ws.currency })),
    ws.currency,
    opts.rateLoader,
  );
  if (converted.unconverted.length > 0) opts.onUnconverted?.(converted.unconverted);
  const byKey = new Map<string, Record<string, unknown>>();
  for (const b of converted.rows) {
    const rowKey = [b.date, b.channel, b.accountId, b.dimensionType, b.dimensionValue].join("|");
    const prev = byKey.get(rowKey);
    if (prev) {
      for (const f of ["spend", "impressions", "clicks", "conversions", "revenue"]) {
        prev[f] = num(prev[f]) + num((b as unknown as Record<string, unknown>)[f]);
      }
      continue;
    }
    byKey.set(rowKey, {
      id: createId("brk"),
      row_key: rowKey,
      date: b.date,
      channel: b.channel,
      account_id: b.accountId,
      dimension_type: b.dimensionType,
      dimension_value: b.dimensionValue.slice(0, 200),
      spend: num(b.spend),
      impressions: Math.round(num(b.impressions)),
      clicks: Math.round(num(b.clicks)),
      conversions: num(b.conversions),
      revenue: num(b.revenue),
      frequency: num(b.frequency),
      native_currency: b.nativeCurrency,
      fx_rate: b.fxRate,
    });
  }
  return wdb.upsertRows("audience_breakdowns", [...byKey.values()], ["row_key"], [
    "native_currency",
    "fx_rate",
    "spend",
    "impressions",
    "clicks",
    "conversions",
    "revenue",
    "frequency",
  ]);
}

// Returns the internal campaigns.id, creating or refreshing the row.
export async function upsertCampaign(
  wdb: WorkspaceDB,
  input: {
    channel: ChannelId | string;
    accountId: string;
    externalId: string;
    name: string;
    currency: string;
    status?: string;
    objective?: string | null;
    dailyBudget?: number | null;
  },
  cache?: Map<string, string>,
): Promise<string> {
  const cacheKey = `cmp:${input.channel}:${input.externalId}`;
  const hit = cache?.get(cacheKey);
  if (hit) return hit;
  const existing = await wdb.first<{ id: string }>(
    `SELECT id FROM campaigns WHERE workspace_id = ? AND channel = ? AND external_id = ?`,
    input.channel,
    input.externalId,
  );
  let id: string;
  if (existing) {
    id = existing.id;
    const updates: Record<string, unknown> = { name: input.name, updated_at: new Date().toISOString() };
    if (input.status) updates.status = input.status;
    if (input.objective) updates.objective = input.objective;
    if (input.dailyBudget != null) updates.daily_budget = input.dailyBudget;
    await wdb.updateById("campaigns", id, updates);
  } else {
    id = createId("cmp");
    await wdb.insert("campaigns", {
      id,
      channel: input.channel,
      external_id: input.externalId,
      account_id: input.accountId,
      name: input.name,
      status: input.status ?? "UNKNOWN",
      objective: input.objective ?? null,
      daily_budget: input.dailyBudget ?? null,
      currency: input.currency,
    });
  }
  cache?.set(cacheKey, id);
  return id;
}

export async function upsertAdGroup(
  wdb: WorkspaceDB,
  input: {
    channel: ChannelId | string;
    campaignId: string | null;
    externalId: string;
    name: string;
    status?: string;
    targetingSummary?: unknown;
  },
  cache?: Map<string, string>,
): Promise<string> {
  const cacheKey = `adg:${input.channel}:${input.externalId}`;
  const hit = cache?.get(cacheKey);
  if (hit) return hit;
  const existing = await wdb.first<{ id: string }>(
    `SELECT id FROM ad_groups WHERE workspace_id = ? AND channel = ? AND external_id = ?`,
    input.channel,
    input.externalId,
  );
  let id: string;
  if (existing) {
    id = existing.id;
    await wdb.updateById("ad_groups", id, {
      name: input.name,
      ...(input.status ? { status: input.status } : {}),
    });
  } else {
    id = createId("adg");
    await wdb.insert("ad_groups", {
      id,
      channel: input.channel,
      campaign_id: input.campaignId,
      external_id: input.externalId,
      name: input.name,
      status: input.status ?? "UNKNOWN",
      targeting_summary_json: JSON.stringify(input.targetingSummary ?? {}),
    });
  }
  cache?.set(cacheKey, id);
  return id;
}

export async function upsertCreative(
  wdb: WorkspaceDB,
  input: {
    channel: ChannelId | string;
    sourceType: "paid" | "organic";
    externalId: string;
    title: string;
    caption?: string | null;
    r2ThumbKey?: string | null;
    phash?: string | null;
    mediaType?: "image" | "video" | "carousel" | "text";
    landingUrl?: string | null;
  },
  cache?: Map<string, string>,
): Promise<string> {
  const cacheKey = `crt:${input.channel}:${input.sourceType}:${input.externalId}`;
  const hit = cache?.get(cacheKey);
  if (hit) return hit;
  const existing = await wdb.first<{ id: string; r2_thumb_key: string | null }>(
    `SELECT id, r2_thumb_key FROM creative_assets
     WHERE workspace_id = ? AND channel = ? AND source_type = ? AND external_id = ?`,
    input.channel,
    input.sourceType,
    input.externalId,
  );
  let id: string;
  if (existing) {
    id = existing.id;
    const updates: Record<string, unknown> = { title: input.title.slice(0, 200) };
    if (input.caption) updates.caption = input.caption;
    if (input.landingUrl) updates.landing_url = input.landingUrl;
    if (input.r2ThumbKey && !existing.r2_thumb_key) {
      updates.r2_thumb_key = input.r2ThumbKey;
      if (input.phash) updates.phash = input.phash;
    }
    await wdb.updateById("creative_assets", id, updates);
  } else {
    id = createId("crt");
    await wdb.insert("creative_assets", {
      id,
      channel: input.channel,
      source_type: input.sourceType,
      external_id: input.externalId,
      phash: input.phash ?? (await sha256Hex(`${input.channel}:${input.externalId}`)).slice(0, 16),
      media_type: input.mediaType ?? "image",
      title: input.title.slice(0, 200),
      caption: input.caption ?? null,
      r2_thumb_key: input.r2ThumbKey ?? null,
      landing_url: input.landingUrl ?? null,
    });
  }
  cache?.set(cacheKey, id);
  return id;
}

// Copies a remote thumbnail into private R2 so expiring platform CDN URLs never break
// the creative boards. Skips the download when the object already exists.
export async function mirrorThumbnail(
  wdb: WorkspaceDB,
  storage: R2Bucket,
  sourceUrl: string | null | undefined,
  assetKeySeed: string,
): Promise<{ r2Key: string | null; phash: string | null }> {
  if (!sourceUrl || !/^https:\/\//.test(sourceUrl)) return { r2Key: null, phash: null };
  try {
    const res = await fetch(sourceUrl);
    if (!res.ok) return { r2Key: null, phash: null };
    const contentType = res.headers.get("content-type") || "image/jpeg";
    if (!contentType.startsWith("image/")) return { r2Key: null, phash: null };
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > 8 * 1024 * 1024) return { r2Key: null, phash: null };
    const digest = await crypto.subtle.digest("SHA-256", buf);
    const phash = Array.from(new Uint8Array(digest))
      .slice(0, 8)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const ext = contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";
    const safeSeed = assetKeySeed.replace(/[^a-zA-Z0-9_-]/g, "_");
    const r2Key = wdb.buildR2Key("creatives", `${safeSeed}_${phash}.${ext}`);
    const head = await storage.head(r2Key);
    if (!head) {
      await storage.put(r2Key, buf, {
        httpMetadata: { contentType },
        customMetadata: { workspaceId: wdb.workspaceId, phash },
      });
    }
    return { r2Key, phash };
  } catch {
    return { r2Key: null, phash: null };
  }
}

export async function archiveRawJson(
  wdb: WorkspaceDB,
  storage: R2Bucket,
  channel: string,
  accountId: string,
  label: string,
  payload: unknown,
): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safeAcc = accountId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, "_");
  const key = wdb.buildR2Key("raw", `${channel}/${safeAcc}/${stamp}_${safeLabel}.json`);
  await storage.put(key, JSON.stringify(payload), {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { workspaceId: wdb.workspaceId, channel, accountId },
  });
  return key;
}

// Splits [start, end] into consecutive chunks of at most `days` days (inclusive).
export function chunkDateRange(start: string, end: string, days: number): Array<{ start: string; end: string }> {
  const out: Array<{ start: string; end: string }> = [];
  let cur = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (cur <= last) {
    const chunkEnd = new Date(cur.getTime() + (days - 1) * 86_400_000);
    const e = chunkEnd < last ? chunkEnd : last;
    out.push({ start: cur.toISOString().slice(0, 10), end: e.toISOString().slice(0, 10) });
    cur = new Date(e.getTime() + 86_400_000);
  }
  return out;
}
