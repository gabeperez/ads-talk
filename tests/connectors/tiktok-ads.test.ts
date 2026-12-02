import { afterEach, describe, expect, it } from "vitest";
import { TIKTOK_MAX_SPAN_DAYS, tiktokAdsAdapter } from "../../src/connectors/adapters/tiktok-ads.ts";
import { fetchJson, PlatformAuthError, PlatformRateLimitError } from "../../src/connectors/http.ts";
import { discoverTikTokAdvertisers } from "../../src/worker/platform-oauth.ts";
import { imageResponse, installFetch, makeCtx } from "./fake-ctx.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const ok = (data: unknown) => ({ code: 0, message: "OK", request_id: "r1", data });
const pageInfo = (page: number, totalPage: number) => ({ page, page_size: 1000, total_number: totalPage, total_page: totalPage });

function routes() {
  return [
    (u: URL) =>
      u.pathname.endsWith("/campaign/get/")
        ? ok({ list: [{ campaign_id: "c1", campaign_name: "Spring Sale", operation_status: "ENABLE", objective_type: "CONVERSIONS", budget: 50, budget_mode: "BUDGET_MODE_DAY" }], page_info: pageInfo(1, 1) })
        : undefined,
    (u: URL) =>
      u.pathname.endsWith("/adgroup/get/")
        ? ok({ list: [{ adgroup_id: "g1", adgroup_name: "JP 18-34", campaign_id: "c1", operation_status: "ENABLE" }], page_info: pageInfo(1, 1) })
        : undefined,
    (u: URL) =>
      u.pathname.endsWith("/ad/get/")
        ? ok({ list: [{ ad_id: "a1", ad_name: "Hook v2", adgroup_id: "g1", campaign_id: "c1", video_id: "v1", ad_text: "Try it", landing_page_url: "https://example.com" }], page_info: pageInfo(1, 1) })
        : undefined,
    (u: URL) => {
      if (!u.pathname.endsWith("/report/integrated/get/")) return undefined;
      const page = Number(u.searchParams.get("page"));
      if (u.searchParams.get("report_type") === "AUDIENCE") {
        const dims = JSON.parse(u.searchParams.get("dimensions")!) as string[];
        const d = dims.includes("age")
          ? { age: "AGE_25_34", gender: "FEMALE", stat_time_day: `${u.searchParams.get("start_date")} 00:00:00` }
          : { country_code: "JP", stat_time_day: `${u.searchParams.get("start_date")} 00:00:00` };
        return ok({ list: [{ dimensions: d, metrics: { spend: "4.00", impressions: "100", clicks: "3", conversion: "1" } }], page_info: pageInfo(1, 1) });
      }
      const requested = JSON.parse(u.searchParams.get("metrics") || "[]") as string[];
      if (!requested.includes("spend")) {
        // Funnel report: this advertiser does not support the add-to-cart metric.
        if (requested.includes("web_event_add_to_cart")) return { code: 40002, message: "Invalid metric: web_event_add_to_cart" };
        const metrics: Record<string, string> = {};
        if (requested.includes("complete_payment")) metrics.complete_payment = "2";
        if (requested.includes("initiate_checkout")) metrics.initiate_checkout = "5";
        return ok({
          list: [{ dimensions: { ad_id: "a1", stat_time_day: `${u.searchParams.get("start_date")} 00:00:00` }, metrics }],
          page_info: pageInfo(1, 1),
        });
      }
      // Two pages per chunk to prove pagination is followed.
      return ok({
        list: [
          {
            dimensions: { ad_id: "a1", stat_time_day: `${u.searchParams.get("start_date")} 00:00:00` },
            metrics: {
              campaign_id: "c1",
              campaign_name: "Spring Sale",
              adgroup_id: "g1",
              adgroup_name: "JP 18-34",
              ad_name: "Hook v2",
              spend: page === 1 ? "10.50" : "1.50",
              impressions: "2000",
              reach: "1500",
              clicks: "40",
              frequency: "1.33",
              conversion: "3",
              total_complete_payment_rate: "120.00",
              video_watched_2s: "800",
              video_views_p100: "90",
            },
          },
        ],
        page_info: pageInfo(page, 2),
      });
    },
    (u: URL) =>
      u.pathname.endsWith("/file/video/ad/info/") ? ok({ list: [{ video_id: "v1", video_cover_url: "https://p16-sign.tiktokcdn.com/cover.jpg" }] }) : undefined,
    (u: URL) => (u.hostname === "p16-sign.tiktokcdn.com" ? imageResponse() : undefined),
  ];
}

describe("TikTok Ads adapter", () => {
  it("chunks to the 30-day span, follows pagination, and maps report rows", async () => {
    const calls = installFetch(routes());
    const { ctx, wdb } = makeCtx({
      channel: "tiktok_ads",
      accountId: "7000",
      metadata: { currency: "JPY" },
      startDate: "2026-10-01",
      endDate: "2026-11-05",
    });
    const result = await tiktokAdsAdapter.sync(ctx);

    expect(TIKTOK_MAX_SPAN_DAYS).toBe(30);
    const reportCalls = calls.map((c) => new URL(c.url)).filter((u) => u.pathname.endsWith("/report/integrated/get/") && u.searchParams.get("report_type") === "BASIC" && (u.searchParams.get("metrics") || "").includes("spend"));
    // 36 days = 2 chunks x 2 pages.
    expect(reportCalls).toHaveLength(4);
    const first = reportCalls[0]!;
    expect(first.origin + first.pathname).toBe("https://business-api.tiktok.com/open_api/v1.3/report/integrated/get/");
    expect(first.searchParams.get("advertiser_id")).toBe("7000");
    expect(first.searchParams.get("data_level")).toBe("AUCTION_AD");
    expect(JSON.parse(first.searchParams.get("dimensions")!)).toEqual(["ad_id", "stat_time_day"]);
    expect(first.searchParams.get("start_date")).toBe("2026-10-01");
    expect(first.searchParams.get("end_date")).toBe("2026-10-30");
    expect(first.searchParams.get("page_size")).toBe("1000");
    expect(reportCalls[1]!.searchParams.get("page")).toBe("2");
    expect(reportCalls[2]!.searchParams.get("start_date")).toBe("2026-10-31");
    expect(reportCalls[2]!.searchParams.get("end_date")).toBe("2026-11-05");
    expect(calls[0]!.headers["access-token"]).toBe("tok_123");
    expect(calls[0]!.headers.authorization).toBeUndefined();

    const rows = wdb.tables.daily_metrics!;
    expect(rows).toHaveLength(2);
    // Both pages for the same ad/day are summed.
    expect(rows[0]).toMatchObject({
      date: "2026-10-01",
      channel: "tiktok_ads",
      currency: "JPY",
      attribution_window: "tiktok_ads_default",
      spend: 12,
      impressions: 4000,
      clicks: 80,
      conversions: 6,
      revenue: 240,
      video_3s_views: 1600,
      video_thruplays: 180,
      link_clicks: 80,
      purchases: 2,
      checkouts: 5,
      add_to_cart: 0,
    });
    // Unsupported funnel names are probed once and remembered on the connection.
    const conn = wdb.tables.connections?.[0];
    if (conn) expect(JSON.parse(String(conn.metadata_json)).tiktokFunnelMetrics).toEqual(["complete_payment", "initiate_checkout"]);
    expect(wdb.tables.campaigns![0]).toMatchObject({ external_id: "c1", name: "Spring Sale", daily_budget: 50, currency: "JPY" });
    expect(wdb.tables.creative_assets![0]).toMatchObject({ external_id: "a1", title: "Hook v2", media_type: "video", caption: "Try it" });
    expect(wdb.tables.creative_assets![0]!.r2_thumb_key).toBeTruthy();
    const brk = wdb.tables.audience_breakdowns!;
    expect(brk.some((b) => b.dimension_value === "AGE_25_34 / FEMALE")).toBe(true);
    expect(brk.some((b) => b.dimension_type === "geo" && b.dimension_value === "JP")).toBe(true);
    expect(result.creativesMirrored).toBe(1);
  });

  it("classifies TikTok body codes: 40105 is auth, 40100 is a rate limit", async () => {
    installFetch([() => ({ code: 40105, message: "Access token is incorrect or has been revoked." })]);
    const { ctx } = makeCtx({ channel: "tiktok_ads", accountId: "7000", startDate: "2026-11-01", endDate: "2026-11-01" });
    await expect(tiktokAdsAdapter.sync(ctx)).rejects.toBeInstanceOf(PlatformAuthError);
    installFetch([() => ({ code: 40100, message: "Too many requests" })]);
    await expect(fetchJson("TikTok", "https://business-api.tiktok.com/x")).rejects.toBeInstanceOf(PlatformRateLimitError);
    installFetch([() => ({ code: 40102, message: "Access token has expired" })]);
    await expect(fetchJson("TikTok", "https://business-api.tiktok.com/x")).rejects.toBeInstanceOf(PlatformAuthError);
  });

  it("discovers advertiser names and currency via advertiser/info", async () => {
    const calls = installFetch([
      (u) =>
        u.pathname.endsWith("/advertiser/info/")
          ? ok({ list: [{ advertiser_id: "7000", name: "Acme JP", currency: "JPY", timezone: "Asia/Tokyo", status: "STATUS_ENABLE" }] })
          : undefined,
    ]);
    const accounts = await discoverTikTokAdvertisers("tok", ["7000"]);
    expect(accounts[0]).toMatchObject({ accountId: "7000", accountName: "Acme JP", metadata: { currency: "JPY", timezone: "Asia/Tokyo" } });
    const u = new URL(calls[0]!.url);
    expect(JSON.parse(u.searchParams.get("advertiser_ids")!)).toEqual(["7000"]);
    expect(calls[0]!.headers["access-token"]).toBe("tok");
  });
});
