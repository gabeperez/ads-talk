import type { BrandOption } from "./brand-types.ts";

// Contract between GET /api/w/:wsId/report (server) and the Overview page (client).
// All money is in the workspace currency (rows are FX-converted on sync).

export type ReportPreset = "7d" | "14d" | "30d" | "90d" | "mtd" | "ytd" | "365d" | "custom";

export interface ReportQuery {
  startDate: string; // YYYY-MM-DD inclusive
  endDate: string; // YYYY-MM-DD inclusive
  compare: "previous" | "none"; // previous = the equal-length window right before startDate
  accountIds?: string[]; // platform account ids (connections.account_id); empty = all
  campaignIds?: string[]; // internal campaigns.id; empty = all in the selected accounts
  channels?: string[]; // ChannelId values; empty = all
  brandIds?: string[]; // brands.id; expands to their accounts (intersected with accountIds when both are set)
}

// Raw additive totals. Funnel fields are 0 when the platform does not report them.
export interface MetricTotals {
  spend: number;
  impressions: number;
  reach: number; // summed per day/row, so an approximate upper bound on unique reach
  clicks: number; // all clicks
  linkClicks: number;
  landingPageViews: number;
  addToCart: number;
  checkouts: number;
  purchases: number;
  leads: number;
  registrations: number;
  conversions: number; // purchases + leads + registrations as counted by the adapters
  revenue: number;
  sessions: number;
  videoViews: number; // 3-second views
  thruplays: number;
  organicEngagements: number; // likes + comments + shares + saves
}

// Derived ratios, always computed from MetricTotals (never averaged). 0 when the
// denominator is 0; the client shows "n/a" in that case.
export interface DerivedMetrics {
  ctr: number; // clicks / impressions * 100
  linkCtr: number; // linkClicks / impressions * 100
  cpc: number; // spend / clicks
  cpm: number; // spend * 1000 / impressions
  frequency: number; // impressions / reach
  cpa: number; // spend / conversions
  costPerPurchase: number;
  costPerLead: number;
  costPerLandingPageView: number;
  roas: number; // revenue / spend
  conversionRate: number; // conversions / clicks * 100
  landingPageViewRate: number; // landingPageViews / linkClicks * 100
  hookRate: number; // videoViews / impressions * 100
}

export type MetricSet = MetricTotals & DerivedMetrics;

export interface DailyPoint extends MetricTotals {
  date: string;
}

export interface AccountOption {
  connectionId: string;
  brandId: string | null;
  brandName: string | null;
  parentName: string | null; // GA4 account, Meta business, Google Ads manager
  accountId: string;
  accountName: string;
  channel: string;
  liveSync: boolean;
  status: string; // connections.status
  syncStatus: string | null; // latest sync run status
  syncProgress: string | null; // e.g. "4/12"
  lastSyncedAt: string | null;
  lastError: string | null;
  spend: number; // in range, for sorting the picker
}

export interface CampaignOption {
  id: string;
  name: string;
  channel: string;
  accountId: string;
  objective: string | null;
  status: string;
  spend: number; // in range
}

export interface CampaignRow extends CampaignOption {
  accountName: string;
  dailyBudget: number | null;
  metrics: MetricSet;
  previous: MetricSet | null;
  spark: number[]; // daily spend across the range, oldest first
}

export interface CreativeRow {
  id: string;
  title: string;
  channel: string;
  sourceType: "paid" | "organic";
  mediaType: string;
  thumbUrl: string | null; // /api/w/:wsId/media/... or null
  landingUrl: string | null;
  caption: string | null;
  campaignIds: string[];
  campaignNames: string[];
  metrics: MetricSet;
  previous: MetricSet | null;
  spark: number[]; // daily clicks across the range
}

export interface BreakdownRow {
  value: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  revenue: number;
  ctr: number;
  cpa: number;
}

export interface ReportResponse {
  query: ReportQuery;
  currency: string;
  dateRange: { startDate: string; endDate: string; days: number };
  compareRange: { startDate: string; endDate: string; label: string } | null; // label: "previous 30 days"
  generatedAt: string;
  freshness: {
    oldestSyncAt: string | null; // least recent last_synced_at among selected live accounts
    newestDataDate: string | null; // max(date) with rows in the selection
    syncingCount: number;
    failedAccounts: Array<{ accountName: string; error: string }>;
  };
  notes: string[]; // data caveats to show verbatim (e.g. unconverted currency, approx reach)
  options: { accounts: AccountOption[]; campaigns: CampaignOption[]; brands: BrandOption[] }; // for the pickers
  totals: MetricSet;
  previous: MetricSet | null;
  budget: {
    monthlyTarget: number | null; // workspaces.monthly_budget_target
    month: string; // YYYY-MM of endDate
    monthSpend: number; // spend in that calendar month up to endDate (selection applied)
    daysElapsed: number;
    daysInMonth: number;
    projectedMonthSpend: number; // monthSpend / daysElapsed * daysInMonth
  };
  targets: { cpa: number | null; roas: number | null }; // workspace targets
  daily: DailyPoint[]; // every date in range, zero-filled
  previousDaily: DailyPoint[] | null; // compare window, zero-filled
  byChannel: Array<{ channel: string; metrics: MetricSet; previous: MetricSet | null }>;
  byAccount: Array<{ accountId: string; accountName: string; channel: string; metrics: MetricSet }>;
  campaigns: CampaignRow[]; // sorted by spend desc, max 200
  creatives: CreativeRow[]; // paid + organic, sorted by spend then impressions, max 60
  breakdowns: { geo: BreakdownRow[]; ageGender: BreakdownRow[]; placement: BreakdownRow[] }; // max 25 each
  dayOfWeek: Array<{ dow: number; days: number; spend: number; conversions: number; clicks: number; revenue: number }>; // 0 = Sunday, totals across the range
  highlights: {
    peakConversionDay: { date: string; conversions: number } | null;
    cheapestCpaDay: { date: string; cpa: number; conversions: number } | null; // days with >= 3 conversions only
    peakSpendDay: { date: string; spend: number } | null;
  };
  web: {
    hasData: boolean;
    totals: { sessions: number; conversions: number; revenue: number };
    byChannelGroup: Array<{ group: string; sessions: number; conversions: number; revenue: number; share: number }>;
  };
  organic: {
    hasData: boolean;
    byChannel: Array<{ channel: string; posts: number; impressions: number; engagements: number; engagementRate: number }>;
  };
  costDrivers: CostDrivers | null; // null without a comparison period or paid conversions in both
  fatigue: FatigueRow[]; // paid ads in the selection, 3 days of rising frequency and falling CTR up to endDate
  boostCandidates: BoostCandidate[]; // unpaid organic posts in the selection with standout engagement
  pendingApprovalCount: number; // campaign plans waiting for a person to approve
  organicPosts: OrganicPost[]; // posts published in the range for the selection, most engaging first, max 60
}

// One organic post (Instagram, Facebook Page, YouTube video). Organic rows are lifetime
// totals dated on the publish day, so publishedDate is the earliest row date in range.
export interface OrganicPost {
  creativeId: string;
  channel: string;
  title: string;
  caption: string | null;
  mediaType: string; // image | video | carousel | text (Instagram reels are stored as video)
  publishedDate: string;
  impressions: number; // views where the platform reports them
  reach: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  engagements: number;
  engagementRate: number; // engagements / max(impressions, reach) * 100; 0 when neither is reported
  thumbUrl: string | null;
  permalink: string | null;
}

// Why cost per conversion moved: CPA = CPM / (CTR x CVR), so its change splits into
// auction cost (CPM), ad engagement (CTR) and landing page / offer (CVR).
export interface CostDrivers {
  deltas: { spendPct: number; cpaPct: number; cpmPct: number; ctrPct: number; cvrPct: number };
  drivers: Array<{ key: "cpm" | "ctr" | "cvr"; label: string; impactPct: number }>; // impact on CPA, largest first
  movers: Array<{ campaignId: string; name: string; channel: string; spend: number; cpa: number; cpaDeltaPct: number }>;
}

export interface FatigueRow {
  creativeId: string;
  title: string;
  channel: string;
  latestFrequency: number;
  latestCtr: number;
  threeDaySpend: number;
  reason: string;
}

export interface BoostCandidate {
  creativeId: string;
  title: string;
  channel: string;
  engagementRate: number; // percent
  impressions: number;
  thumbUrl: string | null;
}

// GET /api/w/:wsId/report/campaigns/:campaignId?startDate&endDate&compare
export interface CampaignDetailResponse {
  campaign: CampaignRow;
  adGroups: Array<{ id: string; name: string; status: string; metrics: MetricSet }>;
  creatives: CreativeRow[];
  daily: DailyPoint[];
  breakdownsNote: string | null; // breakdowns are account-level; say so when relevant
}
