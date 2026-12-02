import { describe, expect, it } from "vitest";
import { buildCostDrivers, buildReport, deriveMetricSet, emptyTotals, pickBoostCandidates } from "../../src/core/report.ts";
import type { CampaignRow, CreativeRow, MetricTotals } from "../../src/core/report-types.ts";
import { WorkspaceDB } from "../../src/core/workspace-db.ts";
import { createFakeD1, seedUserWithWorkspaces } from "../mcp/d1-fake.ts";

const set = (v: Partial<MetricTotals>) => deriveMetricSet({ ...emptyTotals(), ...v });

describe("cost drivers", () => {
  it("splits a CPA change into auction cost, click rate and conversion rate", () => {
    // CPM doubles, CTR and conversion rate unchanged: CPA doubles and CPM is the driver.
    const prev = set({ spend: 100, impressions: 10000, clicks: 100, conversions: 10 });
    const cur = set({ spend: 200, impressions: 10000, clicks: 100, conversions: 10 });
    const cd = buildCostDrivers(cur, prev, []);
    expect(cd?.deltas.cpaPct).toBe(100);
    expect(cd?.drivers[0]?.key).toBe("cpm");
    expect(cd?.drivers[0]?.impactPct).toBe(100);
  });

  it("is null without a comparison or without conversions on both sides", () => {
    const cur = set({ spend: 100, impressions: 1000, clicks: 10, conversions: 2 });
    expect(buildCostDrivers(cur, null, [])).toBeNull();
    expect(buildCostDrivers(cur, set({ spend: 50, impressions: 500, clicks: 5 }), [])).toBeNull();
  });

  it("ranks campaign movers by the size of their CPA change", () => {
    const row = (id: string, cpaNow: number, cpaBefore: number) =>
      ({
        id,
        name: id,
        channel: "meta_ads",
        metrics: set({ spend: cpaNow * 10, impressions: 1000, clicks: 50, conversions: 10 }),
        previous: set({ spend: cpaBefore * 10, impressions: 1000, clicks: 50, conversions: 10 }),
      }) as unknown as CampaignRow;
    const cur = set({ spend: 300, impressions: 3000, clicks: 150, conversions: 30 });
    const prev = set({ spend: 250, impressions: 3000, clicks: 150, conversions: 30 });
    const cd = buildCostDrivers(cur, prev, [row("steady", 10, 10), row("jumped", 20, 10), row("dropped", 8, 10)]);
    expect(cd?.movers.map((m) => m.campaignId)).toEqual(["jumped", "dropped", "steady"]);
  });
});

describe("boost candidates", () => {
  const post = (id: string, engagements: number, impressions: number, spend = 0) =>
    ({
      id,
      title: id,
      channel: "instagram_organic",
      sourceType: spend > 0 ? "paid" : "organic",
      thumbUrl: null,
      metrics: set({ impressions, organicEngagements: engagements, spend }),
    }) as unknown as CreativeRow;

  it("flags unpaid posts at 1.2x the median engagement and at least 4%", () => {
    const picks = pickBoostCandidates([post("a", 30, 1000), post("b", 40, 1000), post("c", 50, 1000), post("star", 90, 1000)]);
    expect(picks.map((p) => p.creativeId)).toEqual(["star"]);
    expect(picks[0]?.engagementRate).toBe(9);
  });

  it("ignores paid rows and returns nothing when no post clears 4%", () => {
    expect(pickBoostCandidates([post("low", 10, 1000), post("paid", 900, 1000, 50)])).toEqual([]);
  });
});

describe("fatigue follows the selection", () => {
  it("flags an ad with 3 days of rising frequency and falling CTR, only inside its campaign", async () => {
    const WS = "ws_f";
    const { d1, raw } = await createFakeD1();
    seedUserWithWorkspaces(raw, "usr_f", [{ id: WS, name: "Fatigue" }]);
    raw.prepare(`UPDATE workspaces SET currency = 'USD' WHERE id = ?`).run(WS);
    const camp = raw.prepare(
      `INSERT INTO campaigns (id, workspace_id, channel, external_id, account_id, name, status) VALUES (?, ?, 'meta_ads', ?, 'act_1', ?, 'ACTIVE')`,
    );
    camp.run("cmp_tired", WS, "t", "Tired");
    camp.run("cmp_fresh", WS, "f", "Fresh");
    raw
      .prepare(
        `INSERT INTO creative_assets (id, workspace_id, channel, source_type, external_id, media_type, title) VALUES ('crt_t', ?, 'meta_ads', 'paid', 'ad_t', 'image', 'Tired ad')`,
      )
      .run(WS);
    const ins = raw.prepare(
      `INSERT INTO daily_metrics (id, workspace_id, date, channel, source_type, account_id, campaign_id, creative_id, currency, row_key, spend, impressions, clicks, frequency)
       VALUES (?, ?, ?, 'meta_ads', 'paid', 'act_1', 'cmp_tired', 'crt_t', 'USD', ?, 10, 1000, ?, ?)`,
    );
    ins.run("m1", WS, "2026-11-08", "k1", 30, 2.0);
    ins.run("m2", WS, "2026-11-09", "k2", 20, 2.6);
    ins.run("m3", WS, "2026-11-10", "k3", 10, 3.1);
    const wdb = WorkspaceDB.openSystem(d1, WS, "test");
    const deps = { loadLatestSyncRuns: async () => new Map(), hasLiveSync: () => true };
    const base = { startDate: "2026-11-01", endDate: "2026-11-10", compare: "none" as const };

    const all = await buildReport(wdb, base, deps);
    expect(all.fatigue.map((f) => f.creativeId)).toEqual(["crt_t"]);
    expect(all.fatigue[0]?.threeDaySpend).toBe(30);
    expect(all.costDrivers).toBeNull();
    expect(all.pendingApprovalCount).toBe(0);

    const other = await buildReport(wdb, { ...base, campaignIds: ["cmp_fresh"] }, deps);
    expect(other.fatigue).toEqual([]);
  });
});
