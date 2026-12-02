import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearCreativeMediaCache,
  parsePreviewIframeSrc,
  resolveCreativeMedia,
  resolveFacebookPost,
  resolveGoogleAd,
  resolveInstagramMedia,
  resolveMetaAdMedia,
  resolveTikTokAd,
} from "../../src/connectors/creative-media.ts";
import { credentialPurpose } from "../../src/connectors/credentials.ts";
import { EnvelopeVault } from "../../src/core/crypto.ts";
import type { EnvBindings } from "../../src/core/types.ts";
import { WorkspaceDB } from "../../src/core/workspace-db.ts";
import { createFakeD1 } from "../mcp/d1-fake.ts";

type Route = (url: URL, init?: RequestInit) => unknown | undefined;

function installFetch(routes: Route[]) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input);
      calls.push(`${init?.method ?? "GET"} ${u.pathname}${u.search}`);
      for (const r of routes) {
        const out = r(u, init);
        if (out === undefined) continue;
        if (out instanceof Response) return out;
        return Response.json(out);
      }
      return Response.json({ error: { message: "Unsupported request", code: 100 } }, { status: 400 });
    }),
  );
  return calls;
}

const metaError = (code: number, status = 400) =>
  new Response(JSON.stringify({ error: { message: "Error", code } }), { status, headers: { "content-type": "application/json" } });

beforeEach(() => clearCreativeMediaCache());
afterEach(() => vi.unstubAllGlobals());

describe("Meta preview iframe parsing", () => {
  it("accepts https Facebook preview iframes and decodes entities", () => {
    const body = '<iframe src="https://www.facebook.com/ads/api/preview_iframe.php?d=AQ&amp;t=AQ" width="540" height="690"></iframe>';
    expect(parsePreviewIframeSrc(body)).toBe("https://www.facebook.com/ads/api/preview_iframe.php?d=AQ&t=AQ");
    expect(parsePreviewIframeSrc("<iframe src='https://business.facebook.com/ads/api/preview_iframe.php?d=1'></iframe>")).toBe(
      "https://business.facebook.com/ads/api/preview_iframe.php?d=1",
    );
  });

  it("rejects other origins, plain http, javascript: and missing frames", () => {
    expect(parsePreviewIframeSrc('<iframe src="https://evil.example/x"></iframe>')).toBeNull();
    expect(parsePreviewIframeSrc('<iframe src="https://www.facebook.com.evil.example/x"></iframe>')).toBeNull();
    expect(parsePreviewIframeSrc('<iframe src="http://www.facebook.com/x"></iframe>')).toBeNull();
    expect(parsePreviewIframeSrc('<iframe src="javascript:alert(1)"></iframe>')).toBeNull();
    expect(parsePreviewIframeSrc("<div>nothing</div>")).toBeNull();
    expect(parsePreviewIframeSrc(undefined)).toBeNull();
  });
});

describe("Meta ad media", () => {
  const previewBody = (fmt: string) => ({ data: [{ body: `<iframe src="https://www.facebook.com/ads/api/preview_iframe.php?d=${fmt}"></iframe>` }] });

  it("plays a boosted Instagram post when the video file is not readable, with placement previews", async () => {
    installFetch([
      (u) =>
        u.pathname.endsWith("/ad_1") && u.searchParams.get("fields")?.startsWith("creative")
          ? { creative: { object_type: "VIDEO", video_id: "v_1", thumbnail_url: "https://scontent.example/t.jpg", effective_instagram_media_id: "ig_1", instagram_permalink_url: "https://www.instagram.com/p/abc/" } }
          : undefined,
      (u) => {
        if (!u.pathname.endsWith("/ad_1/previews")) return undefined;
        const f = u.searchParams.get("ad_format")!;
        return f === "DESKTOP_FEED_STANDARD" ? metaError(100) : previewBody(f);
      },
      (u) => (u.pathname.endsWith("/v_1") ? metaError(10, 403) : undefined),
      (u) =>
        u.pathname.endsWith("/ig_1")
          ? { media_type: "VIDEO", media_url: "https://scontent.cdninstagram.com/v.mp4", thumbnail_url: "https://scontent.cdninstagram.com/p.jpg", permalink: "https://www.instagram.com/p/abc/" }
          : undefined,
    ]);
    const m = await resolveMetaAdMedia("ad_1", "tok");
    expect(m.kind).toBe("video");
    expect(m.video?.url).toBe("https://scontent.cdninstagram.com/v.mp4");
    expect(m.permalink).toBe("https://www.instagram.com/p/abc/");
    expect(m.previews?.map((p) => p.label)).toEqual(["Instagram feed", "Stories", "Reels", "Facebook feed"]);
    expect(m.previews?.find((p) => p.label === "Stories")?.aspect).toBe("vertical");
  });

  it("uses the video source when readable", async () => {
    installFetch([
      (u) => (u.pathname.endsWith("/ad_2") ? { creative: { video_id: "v_2", image_url: "https://scontent.example/i.jpg" } } : undefined),
      (u) => (u.pathname.endsWith("/ad_2/previews") ? { data: [] } : undefined),
      (u) => (u.pathname.endsWith("/v_2") ? { source: "https://video.xx.fbcdn.net/v.mp4", picture: "https://scontent.example/p.jpg" } : undefined),
    ]);
    const m = await resolveMetaAdMedia("ad_2", "tok");
    expect(m.kind).toBe("video");
    expect(m.video).toMatchObject({ url: "https://video.xx.fbcdn.net/v.mp4", posterUrl: "https://scontent.example/p.jpg" });
    expect(m.previews).toEqual([]);
  });

  it("falls back to the full image, and to previews only when there is no file", async () => {
    installFetch([
      (u) => (u.pathname.endsWith("/ad_3") ? { creative: { image_url: "https://scontent.example/full.jpg", effective_object_story_id: "123_456" } } : undefined),
      (u) => (u.pathname.endsWith("/ad_3/previews") ? previewBody(u.searchParams.get("ad_format")!) : undefined),
    ]);
    const m = await resolveMetaAdMedia("ad_3", "tok");
    expect(m.kind).toBe("image");
    expect(m.images?.[0]?.url).toBe("https://scontent.example/full.jpg");
    expect(m.permalink).toBe("https://www.facebook.com/123_456");
  });
});

describe("organic posts", () => {
  it("maps an Instagram carousel with a video slide", async () => {
    installFetch([
      () => ({
        media_type: "CAROUSEL_ALBUM",
        permalink: "https://www.instagram.com/p/c/",
        children: { data: [{ media_type: "IMAGE", media_url: "https://cdn/1.jpg" }, { media_type: "VIDEO", media_url: "https://cdn/2.mp4", thumbnail_url: "https://cdn/2.jpg" }] },
      }),
    ]);
    const m = await resolveInstagramMedia("ig_c", "tok");
    expect(m.kind).toBe("carousel");
    expect(m.items).toEqual([
      { type: "image", url: "https://cdn/1.jpg" },
      { type: "video", url: "https://cdn/2.mp4", posterUrl: "https://cdn/2.jpg" },
    ]);
  });

  it("maps a Facebook video post and a photo post", async () => {
    installFetch([
      (u) =>
        u.pathname.endsWith("/post_v")
          ? { permalink_url: "https://www.facebook.com/p/v", attachments: { data: [{ type: "video_inline", media: { source: "https://video.fbcdn.net/x.mp4", image: { src: "https://scontent/p.jpg" } } }] } }
          : undefined,
      (u) => (u.pathname.endsWith("/post_p") ? { permalink_url: "https://www.facebook.com/p/p", full_picture: "https://scontent/full.jpg" } : undefined),
    ]);
    const v = await resolveFacebookPost("post_v", "tok");
    expect(v).toMatchObject({ kind: "video", video: { url: "https://video.fbcdn.net/x.mp4", posterUrl: "https://scontent/p.jpg" } });
    const p = await resolveFacebookPost("post_p", "tok");
    expect(p).toMatchObject({ kind: "image", images: [{ url: "https://scontent/full.jpg" }], permalink: "https://www.facebook.com/p/p" });
  });
});

describe("TikTok and Google Ads", () => {
  it("resolves a TikTok video ad to its preview file", async () => {
    const calls = installFetch([
      (u) => (u.pathname.endsWith("/ad/get/") ? { code: 0, data: { list: [{ ad_id: "a1", video_id: "vid_1" }] } } : undefined),
      (u) =>
        u.pathname.endsWith("/file/video/ad/info/")
          ? { code: 0, data: { list: [{ video_id: "vid_1", preview_url: "https://v16m.tiktokcdn.com/p.mp4", video_cover_url: "https://p16.tiktokcdn.com/c.jpg" }] } }
          : undefined,
    ]);
    const m = await resolveTikTokAd("7000", "a1", "tok");
    expect(m).toMatchObject({ kind: "video", video: { url: "https://v16m.tiktokcdn.com/p.mp4", posterUrl: "https://p16.tiktokcdn.com/c.jpg" } });
    const adGet = new URL(`https://x${calls[0]!.slice(4)}`);
    expect(JSON.parse(adGet.searchParams.get("filtering")!)).toEqual({ ad_ids: ["a1"] });
    expect(adGet.searchParams.get("advertiser_id")).toBe("7000");
  });

  it("returns a YouTube embed for a Google video ad and nothing for a text ad", async () => {
    installFetch([
      (u, init) => {
        if (!u.pathname.endsWith("googleAds:searchStream")) return undefined;
        const q = JSON.parse(String(init?.body)).query as string;
        if (q.includes("FROM asset")) return [{ results: [{ asset: { youtubeVideoAsset: { youtubeVideoId: "dQw4w9WgXcQ" } } }] }];
        if (q.includes("= 555")) return [{ results: [{ adGroupAd: { ad: { type: "VIDEO_AD", videoAd: { video: { asset: "customers/123/assets/9" } } } } }] }];
        return [{ results: [{ adGroupAd: { ad: { type: "RESPONSIVE_SEARCH_AD" } } }] }];
      },
    ]);
    const v = await resolveGoogleAd({ customerId: "123", adId: "555", accessToken: "tok" });
    expect(v).toMatchObject({ kind: "embed", embed: { provider: "youtube", videoId: "dQw4w9WgXcQ" } });
    const t = await resolveGoogleAd({ customerId: "123", adId: "556", accessToken: "tok" });
    expect(t.kind).toBe("none");
  });
});

describe("media route resolution", () => {
  const KEK = "test-master-kek-secret-at-least-32-bytes-long";
  const WS = "ws_m";

  async function setup() {
    const { d1, raw } = await createFakeD1();
    const vault = new EnvelopeVault(KEK, "v1");
    const dek = await vault.generateWrappedWorkspaceDek(WS);
    raw.prepare(`INSERT INTO users (id, email, password_hash, display_name) VALUES ('usr_1', 'u@example.com', 'x', 'U')`).run();
    raw.prepare(`INSERT INTO organizations (id, name, owner_user_id) VALUES ('org_1', 'Org', 'usr_1')`).run();
    raw
      .prepare(`INSERT INTO workspaces (id, org_id, name, slug, ingest_email_token, wrapped_dek, kek_version) VALUES (?, 'org_1', 'M', 'm', 'tok', ?, ?)`)
      .run(WS, dek.wrappedDek, dek.kekVersion);
    const wdb = WorkspaceDB.openSystem(d1, WS, "test");
    const ws = await wdb.getWorkspace();
    const creds = await vault.encryptForWorkspace(ws.id, ws.wrapped_dek, ws.kek_version, JSON.stringify({ accessToken: "tok" }), credentialPurpose("meta_ads", "read"));
    raw
      .prepare(
        `INSERT INTO connections (id, workspace_id, channel, auth_mode, status, account_id, account_name, encrypted_read_credentials) VALUES ('con_1', ?, 'meta_ads', 'oauth', 'connected', 'act_1', 'Meta', ?)`,
      )
      .run(WS, creds);
    const cr = raw.prepare(`INSERT INTO creative_assets (id, workspace_id, channel, source_type, external_id, media_type, title) VALUES (?, ?, ?, ?, ?, 'video', ?)`);
    cr.run("crt_meta", WS, "meta_ads", "paid", "ad_9", "Boosted post");
    cr.run("crt_yt", WS, "youtube_organic", "organic", "yt123", "Video");
    cr.run("crt_li", WS, "linkedin_ads", "paid", "li1", "LinkedIn ad");
    raw
      .prepare(
        `INSERT INTO daily_metrics (id, workspace_id, date, channel, source_type, account_id, creative_id, currency, row_key) VALUES ('m1', ?, '2026-11-01', 'meta_ads', 'paid', 'act_1', 'crt_meta', 'USD', 'k1')`,
      )
      .run(WS);
    return { wdb, vault, env: {} as EnvBindings };
  }

  it("tells the user to reconnect when the token is rejected, instead of failing", async () => {
    const s = await setup();
    installFetch([() => metaError(190, 401)]);
    const m = await resolveCreativeMedia({ ...s, creativeId: "crt_meta" });
    expect(m.kind).toBe("none");
    expect(m.note).toMatch(/Reconnect/);
  });

  it("embeds YouTube without a platform call and explains LinkedIn", async () => {
    const s = await setup();
    const calls = installFetch([]);
    expect(await resolveCreativeMedia({ ...s, creativeId: "crt_yt" })).toMatchObject({ kind: "embed", embed: { videoId: "yt123" } });
    expect((await resolveCreativeMedia({ ...s, creativeId: "crt_li" })).note).toMatch(/LinkedIn does not share playable media/);
    expect(calls).toEqual([]);
  });

  it("caches a successful result briefly", async () => {
    const s = await setup();
    const calls = installFetch([
      (u) => (u.pathname.endsWith("/ad_9") ? { creative: { image_url: "https://scontent.example/i.jpg" } } : undefined),
      (u) => (u.pathname.endsWith("/ad_9/previews") ? { data: [] } : undefined),
    ]);
    await resolveCreativeMedia({ ...s, creativeId: "crt_meta" });
    const n = calls.length;
    const again = await resolveCreativeMedia({ ...s, creativeId: "crt_meta" });
    expect(again.kind).toBe("image");
    expect(calls.length).toBe(n);
  });
});
