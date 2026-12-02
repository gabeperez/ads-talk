import type { MetricSet } from "../../../core/report-types.ts";
import { money, num, pct, ratioX } from "./format.ts";

export type MetricKey = keyof MetricSet;

export interface MetricDef {
  key: MetricKey;
  label: string;
  short: string;
  tip: string;
  higherIsBetter: boolean | null; // null = neutral (spend)
  format: (v: number, currency: string) => string;
  // Ratios are meaningless when their denominator is 0; show "n/a" instead of 0.
  available?: (m: MetricSet) => boolean;
  // Percentages: changes are shown in percentage points, not percent of percent.
  rate?: boolean;
}

const m = (v: number, c: string) => money(v, c);
const n = (v: number) => num(v);

export const METRICS: Record<string, MetricDef> = {
  spend: {
    key: "spend",
    label: "Money spent",
    short: "Spend",
    tip: "Total ad spend in the selected period, converted to the workspace currency at each day's rate.",
    higherIsBetter: null,
    format: m,
  },
  impressions: {
    key: "impressions",
    label: "Impressions",
    short: "Impr.",
    tip: "How many times ads or posts were shown. One person can see an ad several times.",
    higherIsBetter: true,
    format: n,
  },
  reach: {
    key: "reach",
    label: "Reach (approx.)",
    short: "Reach",
    tip: "People who saw the ads. Platforms report reach per day and per ad, so the sum is an upper bound on unique people.",
    higherIsBetter: true,
    format: n,
  },
  clicks: {
    key: "clicks",
    label: "Clicks",
    short: "Clicks",
    tip: "All clicks on ads, including profile and reaction clicks. Link clicks are counted separately in the funnel.",
    higherIsBetter: true,
    format: n,
  },
  linkClicks: {
    key: "linkClicks",
    label: "Link clicks",
    short: "Link clicks",
    tip: "Clicks that went to the destination URL.",
    higherIsBetter: true,
    format: n,
  },
  landingPageViews: {
    key: "landingPageViews",
    label: "Landing page views",
    short: "LP views",
    tip: "Clicks where the landing page finished loading. Lower than link clicks when people leave before the page loads.",
    higherIsBetter: true,
    format: n,
  },
  conversions: {
    key: "conversions",
    label: "Conversions",
    short: "Conv.",
    tip: "Purchases, leads, and sign-ups as reported by each platform, each event counted once.",
    higherIsBetter: true,
    format: n,
  },
  cpa: {
    key: "cpa",
    label: "Cost per conversion",
    short: "CPA",
    tip: "Money spent divided by conversions. Lower is better.",
    higherIsBetter: false,
    format: m,
    available: (x) => x.conversions > 0,
  },
  roas: {
    key: "roas",
    label: "ROAS",
    short: "ROAS",
    tip: "Return on ad spend: platform-reported revenue divided by money spent. 2.00x means 2 back for every 1 spent.",
    higherIsBetter: true,
    format: (v) => ratioX(v),
    available: (x) => x.spend > 0 && x.revenue > 0,
  },
  revenue: {
    key: "revenue",
    label: "Revenue",
    short: "Revenue",
    tip: "Revenue the platforms attribute to the ads or sessions.",
    higherIsBetter: true,
    format: m,
  },
  sessions: {
    key: "sessions",
    label: "Website sessions",
    short: "Sessions",
    tip: "Visits to the website recorded by GA4, from every source, not only ads.",
    higherIsBetter: true,
    format: n,
  },
  ctr: {
    key: "ctr",
    label: "Click rate (CTR)",
    short: "CTR",
    tip: "Clicks divided by impressions. Shows how often people who saw an ad clicked it.",
    higherIsBetter: true,
    rate: true,
    format: (v) => pct(v),
    available: (x) => x.impressions > 0,
  },
  cpc: {
    key: "cpc",
    label: "Cost per click",
    short: "CPC",
    tip: "Money spent divided by clicks.",
    higherIsBetter: false,
    format: m,
    available: (x) => x.clicks > 0,
  },
  cpm: {
    key: "cpm",
    label: "Cost per 1,000 impressions",
    short: "CPM",
    tip: "Money spent for every 1,000 impressions. Tracks how expensive the audience is to reach.",
    higherIsBetter: false,
    format: m,
    available: (x) => x.impressions > 0,
  },
  frequency: {
    key: "frequency",
    label: "Frequency",
    short: "Freq.",
    tip: "Average times each person saw an ad (impressions divided by reach). Rising frequency with falling click rate is a sign of ad fatigue.",
    higherIsBetter: null,
    format: (v) => v.toFixed(2),
    available: (x) => x.reach > 0,
  },
  purchases: {
    key: "purchases",
    label: "Purchases",
    short: "Purchases",
    tip: "Purchases reported by the platform.",
    higherIsBetter: true,
    format: n,
  },
  leads: {
    key: "leads",
    label: "Leads",
    short: "Leads",
    tip: "Leads reported by the platform (forms and lead events).",
    higherIsBetter: true,
    format: n,
  },
};

export function fmtMetric(def: MetricDef, set: MetricSet | null | undefined, currency: string): string {
  if (!set) return "n/a";
  if (def.available && !def.available(set)) return "n/a";
  return def.format(set[def.key] as number, currency);
}
