import { afterEach, describe, expect, it } from "vitest";
import { GOOGLE_ADS_API_VERSION, googleAdsAdapter } from "../../src/connectors/adapters/google-ads.ts";
import { PlatformAuthError } from "../../src/connectors/http.ts";
import { discoverGoogleAdsAccounts } from "../../src/worker/platform-oauth.ts";
import { imageResponse, installFetch, json, makeCtx, type RecordedCall } from "./fake-ctx.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const query = (c: RecordedCall): string => (JSON.parse(c.body ?? "{}") as { query: string }).query;

const adRow = (date: string, cost: string) => ({
  campaign: { id: "111", name: "Brand Search", status: "ENABLED", advertisingChannelType: "SEARCH" },
  adGroup: { id: "222", name: "Brand terms", status: "ENABLED" },
  adGroupAd: {
    status: "ENABLED",
    ad: { id: "333", name: "Banner", type: "IMAGE_AD", finalUrls: ["https://example.com"], imageAd: { imageUrl: "https://tpc.googlesyndication.com/a.jpg" } },
  },
  metrics: { costMicros: cost, impressions: "1000", clicks: "50", conversions: 2.5, conversionsValue: 300.75, videoTrueviewViews: "7" },
  segments: { date },
});

function streamRoute(u: URL, call: RecordedCall) {
  if (!u.pathname.endsWith("/googleAds:searchStream")) return undefined;
  const q = query(call);
  if (q.includes("FROM ad_group_ad") && q.includes("segments.conversion_action_category")) {
    const day = /BETWEEN '([\d-]+)'/.exec(q)![1]!;
    return [
      {
        results: [
          { adGroupAd: { ad: { id: "333" } }, segments: { date: day, conversionActionCategory: "PURCHASE" }, metrics: { conversions: 1.5 } },
          { adGroupAd: { ad: { id: "333" } }, segments: { date: day, conversionActionCategory: "SUBMIT_LEAD_FORM" }, metrics: { conversions: 1 } },
          { adGroupAd: { ad: { id: "333" } }, segments: { date: day, conversionActionCategory: "PAGE_VIEW" }, metrics: { conversions: 4 } },
        ],
      },
    ];
  }
  if (q.includes("FROM ad_group_ad")) {
    const day = /BETWEEN '([\d-]+)'/.exec(q)![1]!;
    return [{ results: [adRow(day, "12340000")], fieldMask: "metrics.costMicros" }, { results: [] }];
  }
  if (q.includes("FROM age_range_view")) {
    return [{ results: [{ adGroupCriterion: { ageRange: { type: "AGE_RANGE_25_34" } }, metrics: { costMicros: "5000000", impressions: "10" }, segments: { date: "2026-11-01" } }] }];
  }
  if (q.includes("FROM gender_view")) {
    return [{ results: [{ adGroupCriterion: { gender: { type: "FEMALE" } }, metrics: { costMicros: "3000000" }, segments: { date: "2026-11-01" } }] }];
  }
  if (q.includes("FROM geographic_view")) {
    return [
      {
        results: [
          { geographicView: { countryCriterionId: "2392", locationType: "LOCATION_OF_PRESENCE" }, metrics: { costMicros: "2000000" }, segments: { date: "2026-11-01" } },
          { geographicView: { countryCriterionId: "2392", locationType: "AREA_OF_INTEREST" }, metrics: { costMicros: "9000000" }, segments: { date: "2026-11-01" } },
        ],
      },
    ];
  }
  if (q.includes("FROM geo_target_constant")) {
    return [{ results: [{ geoTargetConstant: { id: "2392", countryCode: "JP" } }] }];
  }
  return [];
}

describe("Google Ads adapter", () => {
  it(`calls ${GOOGLE_ADS_API_VERSION} searchStream with the right headers and maps micros to currency`, async () => {
    const calls = installFetch([streamRoute, (u) => (u.hostname === "tpc.googlesyndication.com" ? imageResponse() : undefined)]);
    const { ctx, wdb } = makeCtx({
      channel: "google_ads",
      accountId: "123-456-7890",
      metadata: { loginCustomerId: "999-000-1111", currency: "JPY" },
      env: { GOOGLE_ADS_DEVELOPER_TOKEN: "devtok" },
      startDate: "2026-10-01",
      endDate: "2026-11-05",
      currency: "USD",
    });
    const result = await googleAdsAdapter.sync(ctx);

    const adCalls = calls.filter(
      (c) => c.body && query(c).includes("FROM ad_group_ad") && !query(c).includes("conversion_action_category"),
    );
    // 36 days split into 31-day chunks.
    expect(adCalls).toHaveLength(2);
    expect(query(adCalls[0]!)).toContain("BETWEEN '2026-10-01' AND '2026-10-31'");
    expect(query(adCalls[1]!)).toContain("BETWEEN '2026-11-01' AND '2026-11-05'");
    expect(query(adCalls[0]!)).toContain("metrics.video_trueview_views");
    expect(adCalls[0]!.url).toBe("https://googleads.googleapis.com/v26/customers/1234567890/googleAds:searchStream");
    expect(adCalls[0]!.method).toBe("POST");
    expect(adCalls[0]!.headers.authorization).toBe("Bearer tok_123");
    expect(adCalls[0]!.headers["login-customer-id"]).toBe("9990001111");
    expect(adCalls[0]!.headers["developer-token"]).toBe("devtok");

    const rows = wdb.tables.daily_metrics!;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      date: "2026-10-01",
      channel: "google_ads",
      source_type: "paid",
      account_id: "1234567890",
      currency: "JPY",
      attribution_window: "google_ads_default",
      spend: 12.34,
      impressions: 1000,
      clicks: 50,
      conversions: 2.5,
      revenue: 300.75,
      video_thruplays: 7,
      link_clicks: 50,
      purchases: 1.5,
      leads: 1,
    });
    expect(wdb.tables.campaigns![0]).toMatchObject({ external_id: "111", name: "Brand Search", status: "ENABLED", currency: "JPY" });
    expect(wdb.tables.ad_groups![0]).toMatchObject({ external_id: "222", name: "Brand terms" });
    expect(wdb.tables.creative_assets![0]).toMatchObject({ external_id: "333", media_type: "image" });
    expect(wdb.tables.creative_assets![0]!.r2_thumb_key).toBeTruthy();

    const brk = wdb.tables.audience_breakdowns!;
    expect(brk.find((b) => b.dimension_value === "AGE_RANGE_25_34 / all")).toMatchObject({ spend: 5 });
    expect(brk.find((b) => b.dimension_value === "all / FEMALE")).toMatchObject({ spend: 3 });
    // Area-of-interest rows are dropped so country totals are not double counted.
    expect(brk.find((b) => b.dimension_type === "geo")).toMatchObject({ dimension_value: "JP", spend: 2 });
    expect(result).toMatchObject({ rowsUpserted: 2, creativesMirrored: 1, breakdownsUpserted: 3 });
  });

  it("omits optional headers when not configured", async () => {
    const calls = installFetch([streamRoute]);
    const { ctx } = makeCtx({ channel: "google_ads", accountId: "1234567890", startDate: "2026-11-01", endDate: "2026-11-01" });
    await googleAdsAdapter.sync(ctx);
    expect(calls[0]!.headers["login-customer-id"]).toBeUndefined();
    expect(calls[0]!.headers["developer-token"]).toBeUndefined();
  });

  it("surfaces 401 UNAUTHENTICATED as PlatformAuthError", async () => {
    installFetch([() => json([{ error: { code: 401, message: "Request had invalid authentication credentials.", status: "UNAUTHENTICATED" } }], 401)]);
    const { ctx } = makeCtx({ channel: "google_ads", accountId: "1234567890", startDate: "2026-11-01", endDate: "2026-11-01" });
    await expect(googleAdsAdapter.sync(ctx)).rejects.toBeInstanceOf(PlatformAuthError);
  });
});

describe("Google Ads discovery", () => {
  it("names direct accounts and lists manager clients with loginCustomerId", async () => {
    const calls = installFetch([
      (u) => (u.pathname === "/v26/customers:listAccessibleCustomers" ? { resourceNames: ["customers/100", "customers/200"] } : undefined),
      (u, call) => {
        if (!u.pathname.endsWith("googleAds:searchStream")) return undefined;
        const cid = /customers\/(\d+)\//.exec(u.pathname)![1];
        const q = query(call);
        if (q.includes("FROM customer_client")) {
          return [{ results: [{ customerClient: { id: "300", descriptiveName: "Client Shop", currencyCode: "EUR", manager: false } }] }];
        }
        if (cid === "100") return [{ results: [{ customer: { descriptiveName: "Direct Co", currencyCode: "JPY", manager: false } }] }];
        return [{ results: [{ customer: { descriptiveName: "Agency MCC", currencyCode: "USD", manager: true } }] }];
      },
    ]);
    const accounts = await discoverGoogleAdsAccounts("tok");
    expect(accounts).toEqual([
      expect.objectContaining({ accountId: "100", accountName: "Direct Co", metadata: { currency: "JPY", loginCustomerId: null } }),
      expect.objectContaining({ accountId: "300", accountName: "Client Shop", metadata: { currency: "EUR", loginCustomerId: "200", parentName: "Agency MCC" } }),
    ]);
    const clientCall = calls.find((c) => c.body && query(c).includes("FROM customer_client"))!;
    expect(clientCall.headers["login-customer-id"]).toBe("200");
  });
});
