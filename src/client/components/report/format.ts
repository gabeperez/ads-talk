import type { DailyPoint, MetricSet, MetricTotals } from "../../../core/report-types.ts";
import { formatMoney, formatNumber } from "../../lib/api.ts";

export const CHANNEL_LABELS: Record<string, string> = {
  meta_ads: "Meta Ads",
  google_ads: "Google Ads",
  tiktok_ads: "TikTok Ads",
  linkedin_ads: "LinkedIn Ads",
  x_ads: "X Ads",
  ga4: "GA4",
  facebook_organic: "Facebook Page",
  instagram_organic: "Instagram",
  youtube_organic: "YouTube",
  tiktok_organic: "TikTok organic",
  linkedin_organic: "LinkedIn Page",
  windsor: "Windsor",
  csv_email: "CSV upload",
};

export function channelLabel(ch: string): string {
  return CHANNEL_LABELS[ch] || ch.replace(/_/g, " ");
}

export const isPaidChannel = (ch: string) => ch.endsWith("_ads");
export const isWebChannel = (ch: string) => ch === "ga4";
export const isSocialChannel = (ch: string) => ch.endsWith("_organic");

export function money(n: number, currency: string): string {
  return formatMoney(n, currency);
}

export function num(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2)}M`;
  if (Math.abs(n) >= 10_000) return `${(n / 1000).toFixed(1)}K`;
  return formatNumber(n);
}

export function pct(n: number, digits = 2): string {
  return `${n.toFixed(digits)}%`;
}

export function ratioX(n: number): string {
  return `${n.toFixed(2)}x`;
}

// Change from prev to cur as a percent. null when there is nothing to compare against.
export function deltaPct(cur: number, prev: number | null | undefined): number | null {
  if (prev === null || prev === undefined) return null;
  if (prev === 0) return cur === 0 ? 0 : null;
  return ((cur - prev) / Math.abs(prev)) * 100;
}

export function formatDelta(d: number): string {
  if (d > 300) return `${(1 + d / 100).toFixed(1)}x`;
  const sign = d > 0 ? "+" : "";
  return `${sign}${d.toFixed(Math.abs(d) < 10 ? 1 : 0)}%`;
}

// Change in a rate, in percentage points (2.1% -> 2.9% is +0.8pp).
export function formatPp(d: number): string {
  const sign = d > 0 ? "+" : "";
  return `${sign}${d.toFixed(Math.abs(d) < 10 ? 1 : 0)}pp`;
}

// One delta for any metric: percentage points for rates, percent change otherwise.
// `size` is the change scaled to percent so tone thresholds work the same for both.
export function metricDelta(
  cur: number,
  prev: number | null | undefined,
  opts: { rate?: boolean; higherIsBetter: boolean | null },
): { text: string; tone: "good" | "bad" | "flat" } | null {
  if (prev === null || prev === undefined) return null;
  if (opts.rate) {
    const pp = cur - prev;
    const tone = Math.abs(pp) < 0.05 ? "flat" : deltaTone(pp * 10, opts.higherIsBetter);
    return { text: formatPp(pp), tone };
  }
  const d = deltaPct(cur, prev);
  if (d === null) return null;
  return { text: formatDelta(d), tone: deltaTone(d, opts.higherIsBetter) };
}

// Tone for a delta given whether a higher value is good for that metric.
export function deltaTone(d: number | null, higherIsBetter: boolean | null): "good" | "bad" | "flat" {
  if (d === null || higherIsBetter === null || Math.abs(d) < 0.5) return "flat";
  return d > 0 === higherIsBetter ? "good" : "bad";
}

export function toneColor(tone: "good" | "bad" | "flat"): string {
  if (tone === "good") return "var(--status-positive)";
  if (tone === "bad") return "var(--status-danger)";
  return "var(--ink-secondary)";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function shortDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return `${MONTHS[m - 1]} ${d}`;
}

export function longDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

export function rangeLabel(start: string, end: string): string {
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const thisYear = String(new Date().getUTCFullYear());
  if (sameYear && start.slice(0, 4) === thisYear) return `${shortDate(start)} to ${shortDate(end)}`;
  return `${longDate(start)} to ${longDate(end)}`;
}

export function relativeTime(iso: string | null): string {
  if (!iso) return "never";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "unknown";
  const min = Math.round(ms / 60000);
  if (min < 2) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)} days ago`;
}

const ADDITIVE_KEYS: Array<keyof MetricTotals> = [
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
  const out = {} as MetricTotals;
  for (const k of ADDITIVE_KEYS) out[k] = 0;
  return out;
}

export function addTotals(a: MetricTotals, b: MetricTotals): MetricTotals {
  const out = { ...a };
  for (const k of ADDITIVE_KEYS) out[k] = (a[k] || 0) + (b[k] || 0);
  return out;
}

const safe = (n: number, d: number) => (d > 0 ? n / d : 0);

// Same formulas as the server so client-side rollups (weekly, monthly) match it.
export function derive(t: MetricTotals): MetricSet {
  return {
    ...t,
    ctr: safe(t.clicks * 100, t.impressions),
    linkCtr: safe(t.linkClicks * 100, t.impressions),
    cpc: safe(t.spend, t.clicks),
    cpm: safe(t.spend * 1000, t.impressions),
    frequency: safe(t.impressions, t.reach),
    cpa: safe(t.spend, t.conversions),
    costPerPurchase: safe(t.spend, t.purchases),
    costPerLead: safe(t.spend, t.leads),
    costPerLandingPageView: safe(t.spend, t.landingPageViews),
    roas: safe(t.revenue, t.spend),
    conversionRate: safe(t.conversions * 100, t.clicks),
    landingPageViewRate: safe(t.landingPageViews * 100, t.linkClicks),
    hookRate: safe(t.videoViews * 100, t.impressions),
  };
}

export type Granularity = "day" | "week" | "month";

// ISO week bucket starts Monday.
function bucketKey(date: string, g: Granularity): string {
  if (g === "day") return date;
  if (g === "month") return date.slice(0, 7);
  const d = new Date(`${date}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

export function bucketLabel(key: string, g: Granularity): string {
  if (g === "month") {
    const [y, m] = key.split("-").map(Number);
    return `${MONTHS[(m || 1) - 1]} ${y}`;
  }
  return g === "week" ? `Wk of ${shortDate(key)}` : shortDate(key);
}

export function aggregateDaily(daily: DailyPoint[], g: Granularity): Array<{ key: string; totals: MetricSet }> {
  const map = new Map<string, MetricTotals>();
  for (const p of daily) {
    const k = bucketKey(p.date, g);
    map.set(k, addTotals(map.get(k) ?? emptyTotals(), p));
  }
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, t]) => ({ key, totals: derive(t) }));
}

export function median(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

export function downloadCsv(filename: string, header: string[], rows: Array<Array<string | number>>): void {
  const esc = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const body = [header, ...rows].map((r) => r.map(esc).join(",")).join("\n");
  const blob = new Blob([`﻿${body}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
