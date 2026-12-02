import { describe, expect, it } from "vitest";
import { extractMetaConversions } from "../../src/connectors/adapters/meta-graph.ts";
import { fetchJson, PlatformApiError, PlatformAuthError, PlatformRateLimitError } from "../../src/connectors/http.ts";
import { chunkDateRange, mergeMetricInputs, metricRowKey, type MetricInput } from "../../src/connectors/store.ts";
import { splitSqlStatements } from "../../src/core/schema-bootstrap.ts";

const base: MetricInput = {
  date: "2026-11-01",
  channel: "meta_ads",
  sourceType: "paid",
  accountId: "act_1",
  campaignId: "cmp_1",
  creativeId: "crt_1",
  attributionWindow: "meta_account_default",
  currency: "USD",
};

describe("metric row keys", () => {
  it("are identical for the same dimensions so re-syncs update instead of insert", () => {
    expect(metricRowKey({ ...base, spend: 10 })).toBe(metricRowKey({ ...base, spend: 99 }));
  });

  it("differ when any dimension differs", () => {
    expect(metricRowKey(base)).not.toBe(metricRowKey({ ...base, creativeId: "crt_2" }));
    expect(metricRowKey(base)).not.toBe(metricRowKey({ ...base, date: "2026-11-02" }));
  });

  it("sums duplicate rows inside one batch instead of keeping the last", () => {
    const merged = mergeMetricInputs([
      { ...base, spend: 10, impressions: 100, frequency: 1.2 },
      { ...base, spend: 5, impressions: 50, frequency: 1.5 },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.spend).toBe(15);
    expect(merged[0]!.impressions).toBe(150);
    expect(merged[0]!.frequency).toBe(1.5);
  });
});

describe("Meta conversion extraction", () => {
  it("counts a purchase once even when Meta reports it under overlapping action types", () => {
    const actions = [
      { action_type: "omni_purchase", value: "3" },
      { action_type: "purchase", value: "3" },
      { action_type: "offsite_conversion.fb_pixel_purchase", value: "3" },
    ];
    const values = [
      { action_type: "omni_purchase", value: "300" },
      { action_type: "purchase", value: "300" },
      { action_type: "offsite_conversion.fb_pixel_purchase", value: "300" },
    ];
    expect(extractMetaConversions(actions, values)).toEqual({ conversions: 3, revenue: 300 });
  });

  it("adds leads to purchases since they are different events", () => {
    const actions = [
      { action_type: "purchase", value: "2" },
      { action_type: "lead", value: "5" },
      { action_type: "offsite_conversion.fb_pixel_lead", value: "5" },
    ];
    expect(extractMetaConversions(actions, []).conversions).toBe(7);
  });

  it("uses workspace-configured action types exactly when provided", () => {
    const actions = [
      { action_type: "purchase", value: "2" },
      { action_type: "offsite_conversion.custom.123", value: "4" },
    ];
    expect(extractMetaConversions(actions, [], ["offsite_conversion.custom.123"]).conversions).toBe(4);
  });
});

describe("date chunking", () => {
  it("covers the full range with no gaps or overlaps", () => {
    expect(chunkDateRange("2026-11-01", "2026-11-15", 7)).toEqual([
      { start: "2026-11-01", end: "2026-11-07" },
      { start: "2026-11-08", end: "2026-11-14" },
      { start: "2026-11-15", end: "2026-11-15" },
    ]);
  });
});

describe("platform error classification", () => {
  const mockFetch = (status: number, body: unknown) => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
  };

  it("treats Meta error 190 as an auth problem that needs a reconnect", async () => {
    mockFetch(400, { error: { message: "Error validating access token", code: 190 } });
    await expect(fetchJson("Meta", "https://x.test")).rejects.toBeInstanceOf(PlatformAuthError);
  });

  it("treats Meta error 17 and HTTP 429 as rate limits", async () => {
    mockFetch(400, { error: { message: "User request limit reached", code: 17 } });
    await expect(fetchJson("Meta", "https://x.test")).rejects.toBeInstanceOf(PlatformRateLimitError);
    mockFetch(429, { error: "Too many requests" });
    await expect(fetchJson("Google", "https://x.test")).rejects.toBeInstanceOf(PlatformRateLimitError);
  });

  it("detects TikTok errors returned with HTTP 200", async () => {
    mockFetch(200, { code: 40105, message: "Access token is invalid" });
    await expect(fetchJson("TikTok", "https://x.test")).rejects.toBeInstanceOf(PlatformAuthError);
    mockFetch(200, { code: 40002, message: "Invalid param" });
    await expect(fetchJson("TikTok", "https://x.test")).rejects.toBeInstanceOf(PlatformApiError);
  });
});

describe("migration splitting", () => {
  it("drops comments and empty statements", () => {
    const stmts = splitSqlStatements("-- note\nCREATE TABLE a (x INT);\n\n-- other\nALTER TABLE a ADD COLUMN y INT;\n");
    expect(stmts).toEqual(["CREATE TABLE a (x INT)", "ALTER TABLE a ADD COLUMN y INT"]);
  });
});

describe("FX conversion", () => {
  it("converts each day at that day's rate and keeps native figures", async () => {
    const { convertToWorkspaceCurrency } = await import("../../src/connectors/fx.ts");
    const rates: Record<string, number> = { "2026-11-01": 0.0067, "2026-11-02": 0.0068 };
    const loader = async () => (date: string) => rates[date] ?? null;
    const { rows, unconverted } = await convertToWorkspaceCurrency(
      [
        { date: "2026-11-01", currency: "JPY", spend: 10000, revenue: 30000 },
        { date: "2026-11-02", currency: "JPY", spend: 10000, revenue: 0 },
        { date: "2026-11-02", currency: "USD", spend: 50, revenue: 0 },
      ],
      "USD",
      loader,
    );
    expect(unconverted).toEqual([]);
    const jpy1 = rows.find((r) => r.date === "2026-11-01")!;
    expect(jpy1.currency).toBe("USD");
    expect(jpy1.spend).toBeCloseTo(67);
    expect(jpy1.revenue).toBeCloseTo(201);
    expect(jpy1.nativeSpend).toBe(10000);
    expect(jpy1.nativeCurrency).toBe("JPY");
    const usd = rows.find((r) => r.nativeCurrency === "USD")!;
    expect(usd.spend).toBe(50);
    expect(usd.fxRate).toBe(1);
  });

  it("keeps rows in native currency and reports it when no rate is available", async () => {
    const { convertToWorkspaceCurrency } = await import("../../src/connectors/fx.ts");
    const failing = async () => {
      throw new Error("offline");
    };
    const { rows, unconverted } = await convertToWorkspaceCurrency(
      [{ date: "2026-11-01", currency: "JPY", spend: 1000 }],
      "USD",
      failing,
    );
    expect(unconverted).toEqual(["JPY"]);
    expect(rows[0]!.currency).toBe("JPY");
    expect(rows[0]!.spend).toBe(1000);
  });

  it("falls back to the latest earlier rate for days without a published rate", async () => {
    const { loadDailyRates } = await import("../../src/connectors/fx.ts");
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify([
          { date: "2026-11-20", base: "JPY", quote: "USD", rate: 0.0066 },
          { date: "2026-11-23", base: "JPY", quote: "USD", rate: 0.0067 },
        ]),
        { status: 200 },
      )) as typeof fetch;
    const lookup = await loadDailyRates("JPY", "USD", "2026-11-21", "2026-11-23");
    expect(lookup("2026-11-21")).toBe(0.0066);
    expect(lookup("2026-11-23")).toBe(0.0067);
    expect(lookup("2026-11-01")).toBeNull();
  });
});

describe("migration splitting with semicolons in comments", () => {
  it("does not split a statement on a semicolon inside a comment", () => {
    const stmts = splitSqlStatements("-- first part; second part\nALTER TABLE a ADD COLUMN y INT;");
    expect(stmts).toEqual(["ALTER TABLE a ADD COLUMN y INT"]);
  });
});
