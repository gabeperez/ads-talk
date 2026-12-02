import { describe, expect, it } from "vitest";
import { extractMetaFunnel } from "../../src/connectors/adapters/meta-graph.ts";
import {
  buildCampaignDetail,
  buildReport,
  dailyHighlights,
  dayOfWeekTotals,
  deriveMetricSet,
  emptyTotals,
  previousRange,
  zeroFillDaily,
} from "../../src/core/report.ts";
import { buildBottomLine, efficiencyPace } from "../../src/core/report-insights.ts";
import type { ReportQuery } from "../../src/core/report-types.ts";
import { WorkspaceDB } from "../../src/core/workspace-db.ts";
import { createFakeD1, seedUserWithWorkspaces } from "../mcp/d1-fake.ts";

const WS = "ws_r";

async function setup() {
  const { d1, raw } = await createFakeD1();
  seedUserWithWorkspaces(raw, "usr_r", [{ id: WS, name: "Report" }]);
  raw.prepare(`UPDATE workspaces SET currency = 'USD', monthly_budget_target = 1000, target_cpa = 15 WHERE id = ?`).run(WS);
  const conn = raw.prepare(
    `INSERT INTO connections (id, workspace_id, channel, auth_mode, status, account_id, account_name, last_synced_at, encrypted_read_credentials)
     VALUES (?, ?, ?, 'oauth', 'connected', ?, ?, '2026-11-10T00:00:00Z', 'x')`,
  );
  conn.run("con_meta", WS, "meta_ads", "act_1", "Meta One");
  conn.run("con_g", WS, "google_ads", "111", "Google One");
  conn.run("con_ga4", WS, "ga4", "p1", "Site GA4");
  const camp = raw.prepare(
    `INSERT INTO campaigns (id, workspace_id, channel, external_id, account_id, name, status, objective) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  camp.run("cmp_a", WS, "meta_ads", "a", "act_1", "Meta Sales", "ACTIVE", "OUTCOME_SALES");
  camp.run("cmp_b", WS, "meta_ads", "b", "act_1", "Meta Leads", "ACTIVE", "OUTCOME_LEADS");
  camp.run("cmp_g", WS, "google_ads", "g", "111", "Google Search", "ENABLED", null);
  camp.run("cmp_idle", WS, "meta_ads", "i", "act_1", "Idle Active", "ACTIVE", null);
  camp.run("cmp_old", WS, "meta_ads", "o", "act_1", "Old Paused", "PAUSED", null);
  camp.run("cmp_web", WS, "ga4", "channel_group:Organic Search", "p1", "Organic Search", "REPORTING", null);
  raw
    .prepare(
      `INSERT INTO creative_assets (id, workspace_id, channel, source_type, external_id, media_type, title, r2_thumb_key)
       VALUES ('crt_1', ?, 'meta_ads', 'paid', 'ad1', 'image', 'Hero ad', 'workspaces/ws_r/creatives/x.jpg')`,
    )
    .run(WS);

  let n = 0;
  const metric = (
    date: string,
    channel: string,
    source: string,
    account: string,
    campaign: string | null,
    v: Record<string, number>,
    creative: string | null = null,
  ) => {
    const cols = Object.keys(v);
    n++;
    raw
      .prepare(
        `INSERT INTO daily_metrics (id, workspace_id, date, channel, source_type, account_id, campaign_id, creative_id, currency, row_key${cols.map((c) => `, ${c}`).join("")})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'USD', ?${cols.map(() => ", ?").join("")})`,
      )
      .run(`met_${n}`, WS, date, channel, source, account, campaign, creative, `k${n}`, ...Object.values(v));
  };
  metric("2026-11-05", "meta_ads", "paid", "act_1", "cmp_a", {
    spend: 100,
    impressions: 10000,
    reach: 8000,
    clicks: 200,
    link_clicks: 150,
    landing_page_views: 120,
    conversions: 5,
    purchases: 5,
    revenue: 500,
  }, "crt_1");
  metric("2026-11-06", "meta_ads", "paid", "act_1", "cmp_b", { spend: 50, impressions: 5000, clicks: 50, conversions: 1, leads: 1 });
  metric("2026-11-06", "google_ads", "paid", "111", "cmp_g", { spend: 30, impressions: 1000, clicks: 30, conversions: 3 });
  metric("2026-11-07", "ga4", "web", "p1", "cmp_web", { sessions: 400, conversions: 9, revenue: 900 });
  // Previous window (2026-10-29 .. 2026-11-04).
  metric("2026-11-01", "meta_ads", "paid", "act_1", "cmp_a", { spend: 100, impressions: 5000, clicks: 100, conversions: 2 });

  const wdb = WorkspaceDB.openSystem(d1, WS, "test");
  return { wdb, raw };
}

const deps = {
  loadLatestSyncRuns: async () => new Map<string, { status: string; progress: string | null }>(),
  hasLiveSync: (ch: string) => ["meta_ads", "google_ads", "ga4"].includes(ch),
};

const base: ReportQuery = { startDate: "2026-11-05", endDate: "2026-11-11", compare: "previous" };

describe("report helpers", () => {
  it("derives ratios from totals and returns 0 for empty denominators", () => {
    const m = deriveMetricSet({ ...emptyTotals(), spend: 50, impressions: 2000, clicks: 40, conversions: 0, reach: 1000 });
    expect(m.ctr).toBe(2);
    expect(m.cpc).toBe(1.25);
    expect(m.cpm).toBe(25);
    expect(m.frequency).toBe(2);
    expect(m.cpa).toBe(0);
  });

  it("builds the equal-length previous window", () => {
    expect(previousRange("2026-11-05", "2026-11-11")).toEqual({
      startDate: "2026-10-29",
      endDate: "2026-11-04",
      label: "previous 7 days",
    });
  });

  it("zero-fills daily series and groups by weekday", () => {
    const daily = zeroFillDaily(new Map([["2026-11-02", { ...emptyTotals(), spend: 5 }]]), "2026-11-01", "2026-11-03");
    expect(daily.map((d) => d.spend)).toEqual([0, 5, 0]);
    const dow = dayOfWeekTotals(daily);
    expect(dow.reduce((s, d) => s + d.days, 0)).toBe(3);
    expect(dow[1]!.spend).toBe(5); // 2026-11-02 is a Monday
  });

  it("only treats days with 3+ conversions as cheapest-CPA candidates", () => {
    const h = dailyHighlights([
      { date: "2026-11-01", ...emptyTotals(), spend: 10, conversions: 1 },
      { date: "2026-11-02", ...emptyTotals(), spend: 60, conversions: 3 },
    ]);
    expect(h.cheapestCpaDay).toEqual({ date: "2026-11-02", cpa: 20, conversions: 3 });
    expect(h.peakConversionDay?.date).toBe("2026-11-02");
    expect(h.peakSpendDay?.date).toBe("2026-11-02");
  });
});

describe("buildReport", () => {
  it("totals paid data, keeps GA4 conversions out of CPA, and compares with the previous window", async () => {
    const { wdb } = await setup();
    const r = await buildReport(wdb, base, deps);
    expect(r.totals.spend).toBe(180);
    expect(r.totals.impressions).toBe(16000);
    expect(r.totals.clicks).toBe(280);
    expect(r.totals.conversions).toBe(9);
    expect(r.totals.sessions).toBe(400);
    expect(r.totals.cpa).toBe(20);
    expect(r.totals.ctr).toBe(1.75);
    expect(r.totals.roas).toBeCloseTo(2.7778, 3);
    expect(r.totals.landingPageViews).toBe(120);
    expect(r.previous?.spend).toBe(100);
    expect(r.compareRange?.label).toBe("previous 7 days");
    expect(r.daily).toHaveLength(7);
    expect(r.daily[0]!.spend).toBe(100);
    expect(r.daily.at(-1)!.spend).toBe(0);
    expect(r.previousDaily).toHaveLength(7);
    expect(r.dayOfWeek.reduce((s, d) => s + d.days, 0)).toBe(7);
    expect(r.highlights.peakConversionDay).toEqual({ date: "2026-11-05", conversions: 5 });
    expect(r.web.hasData).toBe(true);
    expect(r.web.byChannelGroup[0]).toMatchObject({ group: "Organic Search", sessions: 400, share: 100 });
    expect(r.notes.some((n) => n.includes("upper bound"))).toBe(true);
  });

  it("lists campaigns with previous metrics, sparks, and creatives with thumbnails", async () => {
    const { wdb } = await setup();
    const r = await buildReport(wdb, base, deps);
    expect(r.campaigns.map((c) => c.id)).toEqual(["cmp_a", "cmp_b", "cmp_g"]);
    const a = r.campaigns[0]!;
    expect(a.accountName).toBe("Meta One");
    expect(a.previous?.spend).toBe(100);
    expect(a.spark).toHaveLength(7);
    expect(a.spark[0]).toBe(100);
    const crt = r.creatives.find((c) => c.id === "crt_1")!;
    expect(crt.thumbUrl).toBe(`/api/w/${WS}/media/${encodeURIComponent("workspaces/ws_r/creatives/x.jpg")}`);
    expect(crt.campaignNames).toEqual(["Meta Sales"]);
    expect(crt.spark[0]).toBe(200);
  });

  it("offers active zero-spend campaigns but not paused ones, and ignores the selection for account options", async () => {
    const { wdb } = await setup();
    const r = await buildReport(wdb, { ...base, accountIds: ["111"] }, deps);
    expect(r.options.accounts).toHaveLength(3);
    expect(r.options.accounts.find((a) => a.accountId === "act_1")?.spend).toBe(150);
    expect(r.options.campaigns.map((c) => c.id)).toEqual(["cmp_g"]);
    const all = await buildReport(wdb, base, deps);
    const ids = all.options.campaigns.map((c) => c.id);
    expect(ids).toContain("cmp_idle");
    expect(ids).not.toContain("cmp_old");
    expect(ids).not.toContain("cmp_web");
  });

  it("narrows to selected accounts and campaigns", async () => {
    const { wdb } = await setup();
    const byAccount = await buildReport(wdb, { ...base, accountIds: ["111"] }, deps);
    expect(byAccount.totals.spend).toBe(30);
    expect(byAccount.web.hasData).toBe(false);

    const byCampaign = await buildReport(wdb, { ...base, campaignIds: ["cmp_a"] }, deps);
    expect(byCampaign.totals.spend).toBe(100);
    expect(byCampaign.totals.sessions).toBe(0);
    expect(byCampaign.campaigns.map((c) => c.id)).toEqual(["cmp_a"]);
    expect(byCampaign.notes.some((n) => n.includes("account level"))).toBe(true);
  });

  it("reports budget pace for the end date's month", async () => {
    const { wdb } = await setup();
    const r = await buildReport(wdb, { ...base, endDate: "2026-11-10" }, deps);
    expect(r.budget).toMatchObject({ monthlyTarget: 1000, month: "2026-11", monthSpend: 280, daysElapsed: 10, daysInMonth: 30 });
    expect(r.budget.projectedMonthSpend).toBe(840);
  });

  it("returns campaign detail with creatives and daily series", async () => {
    const { wdb } = await setup();
    const d = await buildCampaignDetail(wdb, "cmp_a", base);
    expect(d?.campaign.metrics.spend).toBe(100);
    expect(d?.creatives.map((c) => c.id)).toEqual(["crt_1"]);
    expect(d?.daily).toHaveLength(7);
    expect(await buildCampaignDetail(wdb, "missing", base)).toBeNull();
    const idle = await buildCampaignDetail(wdb, "cmp_idle", base);
    expect(idle?.campaign.metrics.spend).toBe(0);
  });
});

describe("bottom line", () => {
  it("states spend change, CPA vs target, best and worst campaigns, and budget pace", async () => {
    const { wdb } = await setup();
    const r = await buildReport(wdb, { ...base, endDate: "2026-11-10" }, deps);
    const lines = buildBottomLine(r);
    expect(lines[0]).toBe("You spent $180.00, 80% more than the previous 6 days.");
    expect(lines.some((l) => l.startsWith("Ads drove 9 conversions at $20.00 each"))).toBe(true);
    expect(lines.some((l) => l.includes("33% above the $15.00 target"))).toBe(true);
    expect(lines.some((l) => l.includes("Most efficient campaign: Google Search at $10.00") && l.includes("Least efficient: Meta Sales at $20.00"))).toBe(true);
    expect(lines.some((l) => l.includes("November 2026: $280.00 spent of $1,000.00") && l.includes("under budget"))).toBe(true);
    expect(lines.join(" ")).not.toContain(String.fromCharCode(0x2014));
  });

  it("mentions accounts that failed to sync", async () => {
    const { wdb } = await setup();
    const r = await buildReport(wdb, base, deps);
    r.freshness.failedAccounts = [{ accountName: "Meta One", error: "expired" }];
    expect(buildBottomLine(r).at(-1)).toContain("did not sync (Meta One)");
  });

  it("computes spend-normalized pace", () => {
    const cur = deriveMetricSet({ ...emptyTotals(), spend: 100, clicks: 300 });
    const prev = deriveMetricSet({ ...emptyTotals(), spend: 200, clicks: 400 });
    const clicks = efficiencyPace(cur, prev).find((m) => m.key === "clicks")!;
    expect(clicks.perUnitNow).toBe(3000);
    expect(clicks.change).toBeCloseTo(50);
    expect(efficiencyPace(cur, null).every((m) => m.change === null)).toBe(true);
  });
});

describe("Meta funnel extraction", () => {
  it("counts each funnel family once and prefers inline link clicks", () => {
    const f = extractMetaFunnel(
      [
        { action_type: "link_click", value: "90" },
        { action_type: "landing_page_view", value: "70" },
        { action_type: "omni_add_to_cart", value: "8" },
        { action_type: "add_to_cart", value: "8" },
        { action_type: "offsite_conversion.fb_pixel_add_to_cart", value: "8" },
        { action_type: "initiate_checkout", value: "5" },
        { action_type: "offsite_conversion.fb_pixel_initiate_checkout", value: "5" },
        { action_type: "omni_purchase", value: "3" },
        { action_type: "purchase", value: "3" },
        { action_type: "lead", value: "2" },
        { action_type: "complete_registration", value: "1" },
      ],
      "100",
    );
    expect(f).toEqual({
      linkClicks: 100,
      landingPageViews: 70,
      addToCart: 8,
      checkouts: 5,
      purchases: 3,
      leads: 2,
      registrations: 1,
    });
    expect(extractMetaFunnel([{ action_type: "link_click", value: "12" }]).linkClicks).toBe(12);
    expect(extractMetaFunnel(undefined)).toMatchObject({ linkClicks: 0, purchases: 0 });
  });
});
