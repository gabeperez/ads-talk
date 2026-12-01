import { afterEach, describe, expect, it } from "vitest";
import { adAnalyticsUrl, LINKEDIN_API_VERSION, linkedinAdsAdapter } from "../../src/connectors/adapters/linkedin-ads.ts";
import { PlatformAuthError } from "../../src/connectors/http.ts";
import { discoverLinkedInAdAccounts } from "../../src/worker/platform-oauth.ts";
import { installFetch, json, makeCtx } from "./fake-ctx.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("LinkedIn Ads adapter", () => {
  it("encodes adAnalytics in Rest.li 2.0 form", () => {
    expect(adAnalyticsUrl("123", "2026-11-01", "2026-11-30")).toBe(
      "https://api.linkedin.com/rest/adAnalytics?q=analytics&pivot=CREATIVE&timeGranularity=DAILY" +
        "&dateRange=(start:(year:2026,month:11,day:1),end:(year:2026,month:11,day:30))" +
        "&accounts=List(urn%3Ali%3AsponsoredAccount%3A123)" +
        "&fields=pivotValues,dateRange,costInLocalCurrency,impressions,clicks,landingPageClicks,externalWebsiteConversions,oneClickLeads,conversionValueInLocalCurrency,videoViews,videoCompletions",
    );
  });

  it("pages campaigns, maps creative analytics, and sends version headers", async () => {
    const calls = installFetch([
      (u) => {
        if (!u.pathname.endsWith("/adCampaigns")) return undefined;
        return u.searchParams.get("pageToken")
          ? { elements: [{ id: 2, name: "Retargeting", status: "PAUSED" }], metadata: {} }
          : { elements: [{ id: 1, name: "Prospecting", status: "ACTIVE", objectiveType: "LEAD_GENERATION" }], metadata: { nextPageToken: "abc" } };
      },
      (u) =>
        u.pathname.endsWith("/creatives")
          ? { elements: [{ id: "urn:li:sponsoredCreative:55", name: "Carousel A", campaign: "urn:li:sponsoredCampaign:1" }], metadata: {} }
          : undefined,
      (u) =>
        u.pathname.endsWith("/adAnalytics") && !u.search.includes("start:(year:2026,month:11")
          ? { elements: [] }
          : undefined,
      (u) =>
        u.pathname.endsWith("/adAnalytics")
          ? {
              elements: [
                {
                  pivotValues: ["urn:li:sponsoredCreative:55"],
                  dateRange: { start: { year: 2026, month: 11, day: 3 }, end: { year: 2026, month: 11, day: 3 } },
                  costInLocalCurrency: "19.91833",
                  impressions: 1000,
                  clicks: 12,
                  externalWebsiteConversions: 2,
                  oneClickLeads: 3,
                  conversionValueInLocalCurrency: "150.5",
                  videoViews: 0,
                },
              ],
            }
          : undefined,
    ]);
    const { ctx, wdb } = makeCtx({
      channel: "linkedin_ads",
      accountId: "123",
      metadata: { currency: "EUR" },
      startDate: "2026-10-01",
      endDate: "2026-11-05",
    });
    // Same currency as the account, so no FX request is made.
    wdb.currency = "EUR";
    await linkedinAdsAdapter.sync(ctx);

    for (const c of calls) {
      expect(c.headers["linkedin-version"]).toBe(LINKEDIN_API_VERSION);
      expect(c.headers["x-restli-protocol-version"]).toBe("2.0.0");
      expect(c.headers.authorization).toBe("Bearer tok_123");
    }
    const campaignCalls = calls.filter((c) => c.url.includes("/adCampaigns"));
    expect(campaignCalls).toHaveLength(2);
    expect(campaignCalls[1]!.url).toContain("pageToken=abc");
    const analytics = calls.filter((c) => c.url.includes("/adAnalytics"));
    expect(analytics).toHaveLength(2);
    expect(analytics[0]!.url).toContain("end:(year:2026,month:10,day:31)");
    expect(analytics[1]!.url).toContain("start:(year:2026,month:11,day:1)");

    expect(wdb.tables.campaigns!.map((c) => c.name)).toEqual(["Prospecting", "Retargeting"]);
    const row = wdb.tables.daily_metrics![0]!;
    expect(row).toMatchObject({
      date: "2026-11-03",
      channel: "linkedin_ads",
      currency: "EUR",
      attribution_window: "linkedin_ads_default",
      spend: 19.91833,
      impressions: 1000,
      clicks: 12,
      conversions: 5,
      revenue: 150.5,
    });
    const campaign = wdb.tables.campaigns!.find((c) => c.id === row.campaign_id)!;
    expect(campaign.name).toBe("Prospecting");
    expect(wdb.tables.creative_assets![0]).toMatchObject({ external_id: "55", title: "Carousel A" });
  });

  it("surfaces 401 as PlatformAuthError", async () => {
    installFetch([() => json({ status: 401, serviceErrorCode: 65601, message: "The token used in the request has been revoked by the user" }, 401)]);
    const { ctx } = makeCtx({ channel: "linkedin_ads", accountId: "123", startDate: "2026-11-01", endDate: "2026-11-01" });
    await expect(linkedinAdsAdapter.sync(ctx)).rejects.toBeInstanceOf(PlatformAuthError);
  });

  it("discovers ad accounts across pages with currency metadata", async () => {
    const calls = installFetch([
      (u) =>
        u.pathname === "/rest/adAccounts"
          ? u.searchParams.get("pageToken")
            ? { elements: [{ id: 2, name: "Second", currency: "USD" }] }
            : { elements: [{ id: 1, name: "First", currency: "JPY", status: "ACTIVE" }], metadata: { nextPageToken: "n1" } }
          : undefined,
    ]);
    const accounts = await discoverLinkedInAdAccounts("tok");
    expect(accounts.map((a) => [a.accountId, a.accountName, a.metadata?.currency])).toEqual([
      ["1", "First", "JPY"],
      ["2", "Second", "USD"],
    ]);
    expect(calls[0]!.headers["linkedin-version"]).toBe(LINKEDIN_API_VERSION);
  });
});
