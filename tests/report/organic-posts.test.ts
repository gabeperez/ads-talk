import { describe, expect, it } from "vitest";
import { buildReport } from "../../src/core/report.ts";
import { WorkspaceDB } from "../../src/core/workspace-db.ts";
import { createFakeD1, seedUserWithWorkspaces } from "../mcp/d1-fake.ts";

const WS = "ws_o";
const deps = { loadLatestSyncRuns: async () => new Map(), hasLiveSync: () => true };

async function setup() {
  const { d1, raw } = await createFakeD1();
  seedUserWithWorkspaces(raw, "usr_o", [{ id: WS, name: "Organic" }]);
  raw.prepare(`UPDATE workspaces SET currency = 'USD' WHERE id = ?`).run(WS);
  const crt = raw.prepare(
    `INSERT INTO creative_assets (id, workspace_id, channel, source_type, external_id, media_type, title, caption, r2_thumb_key, landing_url)
     VALUES (?, ?, 'instagram_organic', 'organic', ?, ?, ?, ?, ?, ?)`,
  );
  crt.run("crt_reel", WS, "ig1", "video", "Reel one", "Behind the scenes", "workspaces/ws_o/creatives/r.jpg", "https://instagram.com/p/1");
  crt.run("crt_img", WS, "ig2", "image", "Photo two", null, null, null);
  crt.run("crt_old", WS, "ig3", "image", "Old post", null, null, null);
  const m = raw.prepare(
    `INSERT INTO daily_metrics (id, workspace_id, date, channel, source_type, account_id, creative_id, currency, row_key,
       impressions, reach, organic_likes, organic_comments, organic_shares, organic_saves)
     VALUES (?, ?, ?, 'instagram_organic', 'organic', 'ig_acct', ?, 'USD', ?, ?, ?, ?, ?, ?, ?)`,
  );
  m.run("m1", WS, "2026-11-10", "crt_reel", "k1", 0, 2000, 150, 20, 10, 20);
  m.run("m2", WS, "2026-11-12", "crt_img", "k2", 1000, 800, 40, 5, 0, 5);
  m.run("m3", WS, "2026-09-01", "crt_old", "k3", 500, 400, 90, 9, 0, 0);
  return WorkspaceDB.openSystem(d1, WS, "test");
}

describe("organic posts", () => {
  it("lists posts published in range, most engaging first, with rates from impressions or reach", async () => {
    const wdb = await setup();
    const r = await buildReport(wdb, { startDate: "2026-11-01", endDate: "2026-11-30", compare: "none" }, deps);
    expect(r.organicPosts.map((p) => p.creativeId)).toEqual(["crt_reel", "crt_img"]);
    const reel = r.organicPosts[0]!;
    expect(reel).toMatchObject({ mediaType: "video", publishedDate: "2026-11-10", likes: 150, comments: 20, engagements: 200 });
    expect(reel.engagementRate).toBe(10); // 200 / reach 2000 when impressions are not reported
    expect(reel.thumbUrl).toContain("/api/w/ws_o/media/");
    expect(reel.permalink).toBe("https://instagram.com/p/1");
    expect(r.organicPosts[1]!.engagementRate).toBe(5); // 50 / 1000 impressions
  });

  it("is empty when only campaigns are selected, since posts are not part of campaigns", async () => {
    const wdb = await setup();
    const r = await buildReport(wdb, { startDate: "2026-11-01", endDate: "2026-11-30", compare: "none", campaignIds: ["cmp_x"] }, deps);
    expect(r.organicPosts).toEqual([]);
  });
});
