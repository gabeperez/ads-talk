import { afterEach, describe, expect, it, vi } from "vitest";
import { homePathFor, loginPathFor, safeNextPath } from "../../src/client/lib/session.ts";
import { buildSessionCookie, clearSessionCookie, sessionCookieDomain } from "../../src/worker/auth.ts";

afterEach(() => vi.unstubAllGlobals());

describe("session cookie domain", () => {
  it("covers the base domain and www, and stays host-only elsewhere", () => {
    const base = "https://ads.gabe.social";
    expect(sessionCookieDomain("https://ads.gabe.social/api/auth/me", base)).toBe("ads.gabe.social");
    expect(sessionCookieDomain("https://www.ads.gabe.social/api/auth/me", base)).toBe("ads.gabe.social");
    expect(sessionCookieDomain("http://localhost:5173/api/auth/me", base)).toBeNull();
    expect(sessionCookieDomain("https://ads-talk.example.workers.dev/", base)).toBeNull();
    expect(sessionCookieDomain("https://evilads.gabe.social/", base)).toBeNull();
    expect(sessionCookieDomain("https://ads.gabe.social/", undefined)).toBeNull();
  });

  it("builds a 30-day cookie with the domain, and clears either variant", () => {
    const c = buildSessionCookie("tok", true, 2592000, "ads.gabe.social");
    expect(c).toContain("Max-Age=2592000");
    expect(c).toContain("Domain=ads.gabe.social");
    expect(c).toContain("HttpOnly");
    expect(c).toContain("Secure");
    expect(clearSessionCookie(true)).not.toContain("Domain=");
    expect(clearSessionCookie(true, "ads.gabe.social")).toContain("Domain=ads.gabe.social");
  });
});

describe("login redirects", () => {
  it("only follows same-site next paths", () => {
    expect(safeNextPath("?next=%2Fw%2Fws_1%2Foverview%3Fbrand%3Db1")).toBe("/w/ws_1/overview?brand=b1");
    expect(safeNextPath("?next=//evil.example")).toBeNull();
    expect(safeNextPath("?next=/%5Cevil.example")).toBeNull();
    expect(safeNextPath("?next=https://evil.example")).toBeNull();
    expect(safeNextPath("")).toBeNull();
  });

  it("sends people back to the page they asked for", () => {
    expect(loginPathFor({ pathname: "/w/ws_1/settings", search: "?tab=brands" })).toBe(
      "/login?next=%2Fw%2Fws_1%2Fsettings%3Ftab%3Dbrands",
    );
    expect(loginPathFor({ pathname: "/", search: "" })).toBe("/login");
  });

  it("opens the last workspace used in this browser, else the first", () => {
    const store = new Map<string, string>([["adstalk_last_workspace", "ws_2"]]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: () => {} });
    const ws = [{ id: "ws_1" }, { id: "ws_2" }] as never;
    expect(homePathFor(ws)).toBe("/w/ws_2/overview");
    store.set("adstalk_last_workspace", "ws_gone");
    expect(homePathFor(ws)).toBe("/w/ws_1/overview");
    expect(homePathFor([] as never)).toBe("/account");
  });
});

describe("sliding session renewal", () => {
  async function setup(expiresInDays: number) {
    const { createFakeD1, seedUserWithWorkspaces } = await import("../mcp/d1-fake.ts");
    const { sha256Hex } = await import("../../src/core/crypto.ts");
    const { getSessionUser } = await import("../../src/worker/auth.ts");
    const { d1, raw } = await createFakeD1();
    seedUserWithWorkspaces(raw, "usr_s", [{ id: "ws_s", name: "S" }]);
    const expires = new Date(Date.now() + expiresInDays * 86_400_000).toISOString();
    raw
      .prepare(`INSERT INTO sessions (id, token_hash, user_id, expires_at) VALUES ('ses_1', ?, 'usr_s', ?)`)
      .run(await sha256Hex("tok"), expires);
    const headers: string[] = [];
    const c = {
      req: { url: "https://www.ads.gabe.social/api/auth/me", header: (n: string) => (n === "cookie" ? "adstalk_session=tok" : undefined) },
      env: { DB: d1, APP_BASE_URL: "https://ads.gabe.social" },
      header: (_n: string, v: string) => headers.push(v),
    };
    const user = await getSessionUser(c as never);
    const row = raw.prepare(`SELECT expires_at FROM sessions WHERE id = 'ses_1'`).all()[0] as { expires_at: string };
    return { user, headers, expires, newExpires: row.expires_at };
  }

  it("pushes the expiry forward and re-sets a domain-wide cookie when last renewed over a day ago", async () => {
    const r = await setup(20);
    expect(r.user?.id).toBe("usr_s");
    expect(Date.parse(r.newExpires)).toBeGreaterThan(Date.parse(r.expires) + 9 * 86_400_000);
    expect(r.headers.some((h) => h.includes("Domain=ads.gabe.social") && h.includes("Max-Age=2592000"))).toBe(true);
    expect(r.headers.some((h) => h.includes("Max-Age=0") && !h.includes("Domain="))).toBe(true);
  });

  it("leaves a session renewed within the last day alone", async () => {
    const r = await setup(29.9);
    expect(r.user?.id).toBe("usr_s");
    expect(r.newExpires).toBe(r.expires);
    expect(r.headers).toEqual([]);
  });

  it("rejects an expired session", async () => {
    const r = await setup(-1);
    expect(r.user).toBeNull();
  });
});
