import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractMetaConversions,
  isMetaInsightsTooHeavy,
  metaAsyncInsights,
} from "../../src/connectors/adapters/meta-graph.ts";
import { PlatformApiError, PlatformRateLimitError } from "../../src/connectors/http.ts";
import { metaOAuthScopes } from "../../src/worker/platform-oauth.ts";
import { SYNC_CHUNK_DAYS, syncChunks } from "../../src/worker/sync-dispatch.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sync chunks", () => {
  it("splits a 365-day backfill into newest-first chunks that cover every day once", () => {
    const chunks = syncChunks("2025-12-03", "2026-12-02");
    expect(chunks.length).toBe(Math.ceil(365 / SYNC_CHUNK_DAYS));
    expect(chunks[0]?.end).toBe("2026-12-02");
    expect(chunks.at(-1)?.start).toBe("2025-12-03");
    const days = chunks.reduce(
      (n, c) => n + (Date.parse(c.end) - Date.parse(c.start)) / 86_400_000 + 1,
      0,
    );
    expect(days).toBe(365);
  });

  it("keeps a short hourly window as a single chunk", () => {
    expect(syncChunks("2026-11-29", "2026-12-02")).toEqual([{ start: "2026-11-29", end: "2026-12-02" }]);
  });
});

describe("Meta heavy-query detection", () => {
  it("treats code 1 and 5xx as too heavy, but not rate limits or bad requests", () => {
    expect(isMetaInsightsTooHeavy(new PlatformApiError("Meta", 500, "An unknown error occurred", 1))).toBe(true);
    expect(isMetaInsightsTooHeavy(new PlatformApiError("Meta", 400, "Please reduce the amount of data"))).toBe(true);
    expect(isMetaInsightsTooHeavy(new PlatformApiError("Meta", 400, "Invalid parameter", 100))).toBe(false);
    expect(isMetaInsightsTooHeavy(new PlatformRateLimitError("Meta", "User request limit reached"))).toBe(false);
  });
});

describe("Meta async insights", () => {
  it("creates a job, polls until complete, then pages through results", async () => {
    const calls: string[] = [];
    let polls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? "GET"} ${url}`);
        if (init?.method === "POST") return Response.json({ report_run_id: "rr_1" });
        if (url.includes("rr_1?fields=async_status")) {
          polls++;
          return Response.json({ async_status: polls < 2 ? "Job Running" : "Job Completed" });
        }
        if (url.includes("rr_1/insights") && !url.includes("after=")) {
          return Response.json({ data: [{ ad_id: "1" }], paging: { next: "https://graph.facebook.com/rr_1/insights?after=x" } });
        }
        return Response.json({ data: [{ ad_id: "2" }] });
      }),
    );
    const { rows } = await metaAsyncInsights<{ ad_id: string }>("act_1", { level: "ad" }, "tok", async () => {});
    expect(rows.map((r) => r.ad_id)).toEqual(["1", "2"]);
    expect(polls).toBe(2);
    expect(calls[0]).toMatch(/^POST .*act_1\/insights$/);
  });

  it("fails clearly when Meta reports the job failed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST" ? Response.json({ report_run_id: "rr_2" }) : Response.json({ async_status: "Job Failed" }),
      ),
    );
    await expect(metaAsyncInsights("act_1", {}, "tok", async () => {})).rejects.toThrow(/job failed/);
  });
});

describe("Meta OAuth scopes", () => {
  it("asks only for base scopes by default", () => {
    const scopes = metaOAuthScopes({});
    expect(scopes).toContain("ads_management");
    expect(scopes).not.toContain("instagram_basic");
    expect(scopes).not.toContain("pages_manage_ads");
  });

  it("adds allowed optional scopes and ignores unknown ones", () => {
    const scopes = metaOAuthScopes({ META_OPTIONAL_SCOPES: "instagram_basic, instagram_manage_insights,email" });
    expect(scopes).toContain("instagram_basic");
    expect(scopes).toContain("instagram_manage_insights");
    expect(scopes).not.toContain("email");
  });
});

describe("Meta conversions", () => {
  it("counts a registration once even when Meta reports both registration action types", () => {
    const { conversions } = extractMetaConversions(
      [
        { action_type: "complete_registration", value: "3" },
        { action_type: "offsite_conversion.fb_pixel_complete_registration", value: "3" },
        { action_type: "lead", value: "2" },
      ],
      [],
    );
    expect(conversions).toBe(5);
  });
});
