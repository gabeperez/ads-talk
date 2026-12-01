import { afterEach, describe, expect, it } from "vitest";
import { youtubeAdapter, YT_CHANNEL_DAILY_WINDOW, YT_VIDEO_LIFETIME_WINDOW } from "../../src/connectors/adapters/youtube.ts";
import { PlatformAuthError } from "../../src/connectors/http.ts";
import { imageResponse, installFetch, json, makeCtx } from "./fake-ctx.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function routes() {
  return [
    (u: URL) =>
      u.hostname === "youtubeanalytics.googleapis.com" && u.pathname === "/v2/reports"
        ? {
            kind: "youtubeAnalytics#resultTable",
            columnHeaders: [
              { name: "day", columnType: "DIMENSION", dataType: "STRING" },
              { name: "views", columnType: "METRIC", dataType: "INTEGER" },
              { name: "likes", columnType: "METRIC", dataType: "INTEGER" },
              { name: "comments", columnType: "METRIC", dataType: "INTEGER" },
              { name: "shares", columnType: "METRIC", dataType: "INTEGER" },
            ],
            rows: [
              ["2026-11-01", 1200, 40, 5, 3],
              ["2026-11-02", 900, 30, 2, 1],
            ],
          }
        : undefined,
    (u: URL) =>
      u.pathname === "/youtube/v3/channels"
        ? { items: [{ id: "UC123", contentDetails: { relatedPlaylists: { uploads: "UU123" } } }] }
        : undefined,
    (u: URL) =>
      u.pathname === "/youtube/v3/playlistItems"
        ? { items: [{ contentDetails: { videoId: "vid1", videoPublishedAt: "2026-10-20T10:00:00Z" } }] }
        : undefined,
    (u: URL) =>
      u.pathname === "/youtube/v3/videos"
        ? {
            items: [
              {
                id: "vid1",
                snippet: {
                  title: "Launch video",
                  description: "Hello",
                  publishedAt: "2026-10-20T10:00:00Z",
                  thumbnails: { high: { url: "https://i.ytimg.com/vi/vid1/hqdefault.jpg" } },
                },
                statistics: { viewCount: "5000", likeCount: "120", commentCount: "14" },
              },
            ],
          }
        : undefined,
    (u: URL) => (u.hostname === "i.ytimg.com" ? imageResponse() : undefined),
  ];
}

describe("YouTube adapter", () => {
  it("requests channel==MINE daily metrics and maps rows to organic metrics", async () => {
    const calls = installFetch(routes());
    const { ctx, wdb } = makeCtx({
      channel: "youtube_organic",
      accountId: "UC123",
      startDate: "2026-11-01",
      endDate: "2026-11-02",
    });
    const result = await youtubeAdapter.sync(ctx);

    const report = new URL(calls.find((c) => c.url.includes("/v2/reports"))!.url);
    expect(report.searchParams.get("ids")).toBe("channel==MINE");
    expect(report.searchParams.get("startDate")).toBe("2026-11-01");
    expect(report.searchParams.get("endDate")).toBe("2026-11-02");
    expect(report.searchParams.get("dimensions")).toBe("day");
    expect(report.searchParams.get("metrics")).toBe("views,likes,comments,shares");
    expect(calls[0]!.headers.authorization).toBe("Bearer tok_123");

    const videos = new URL(calls.find((c) => c.url.includes("/youtube/v3/videos"))!.url);
    expect(videos.searchParams.get("id")).toBe("vid1");
    expect(videos.searchParams.get("part")).toBe("snippet,statistics");

    const rows = wdb.tables.daily_metrics!;
    const day1 = rows.find((r) => r.date === "2026-11-01" && r.attribution_window === YT_CHANNEL_DAILY_WINDOW)!;
    expect(day1).toMatchObject({ impressions: 1200, organic_likes: 40, organic_comments: 5, organic_shares: 3, source_type: "organic" });

    const video = rows.find((r) => r.attribution_window === YT_VIDEO_LIFETIME_WINDOW)!;
    expect(video).toMatchObject({ date: "2026-10-20", impressions: 5000, organic_likes: 120, organic_comments: 14 });
    expect(video.creative_id).toBeTruthy();

    const creative = wdb.tables.creative_assets![0]!;
    expect(creative).toMatchObject({ external_id: "vid1", media_type: "video", title: "Launch video" });
    expect(creative.r2_thumb_key).toMatch(/creatives\/yt_vid1_/);
    expect(result).toEqual({ rowsUpserted: 3, creativesMirrored: 1 });
  });

  it("surfaces an invalid token as PlatformAuthError", async () => {
    installFetch([() => json({ error: { code: 401, message: "Invalid Credentials", status: "UNAUTHENTICATED" } }, 401)]);
    const { ctx } = makeCtx({ channel: "youtube_organic", accountId: "UC123", startDate: "2026-11-01", endDate: "2026-11-02" });
    await expect(youtubeAdapter.sync(ctx)).rejects.toBeInstanceOf(PlatformAuthError);
  });
});
