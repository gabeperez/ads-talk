import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { EnvBindings } from "../../src/core/types.ts";
import { evaluateRateLimits, rateLimitMiddleware, rateLimitRulesFor } from "../../src/worker/rate-limit.ts";

// Fake limiter: allows `limit` calls per key, then denies.
function fakeLimiter(limit: number) {
  const counts = new Map<string, number>();
  const keys: string[] = [];
  return {
    keys,
    async limit({ key }: { key: string }) {
      keys.push(key);
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { success: n <= limit };
    },
  };
}

function makeApp() {
  const app = new Hono<{ Bindings: EnvBindings }>();
  app.use("*", rateLimitMiddleware);
  app.post("/api/auth/login", (c) => c.json({ ok: true }));
  app.post("/mcp", (c) => c.json({ ok: true }));
  app.get("/api/health", (c) => c.json({ ok: true }));
  return app;
}

const loginReq = (email = "a@example.com", ip = "203.0.113.5") =>
  new Request("https://ads.example/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify({ email, password: "pw" }),
  });

describe("rate limit route table", () => {
  it("maps sensitive endpoints to limiters", () => {
    expect(rateLimitRulesFor("POST", "/api/auth/login").map((r) => [r.binding, r.key])).toEqual([
      ["RL_LOGIN_IP", "ip"],
      ["RL_LOGIN_EMAIL", "email"],
    ]);
    expect(rateLimitRulesFor("POST", "/api/auth/signup")[0]?.binding).toBe("RL_SIGNUP");
    expect(rateLimitRulesFor("POST", "/api/auth/password/forgot").length).toBe(2);
    expect(rateLimitRulesFor("POST", "/api/auth/verify-email/resend")[0]?.key).toBe("session");
    for (const p of ["/oauth/register", "/oauth/token", "/oauth/authorize"]) {
      expect(rateLimitRulesFor("POST", p)[0]?.binding).toBe("RL_OAUTH");
    }
    expect(rateLimitRulesFor("GET", "/oauth/authorize")[0]?.binding).toBe("RL_OAUTH");
    expect(rateLimitRulesFor("POST", "/mcp")[0]).toMatchObject({ binding: "RL_MCP", key: "bearer" });
    expect(rateLimitRulesFor("GET", "/api/share/abc", { sharePasscode: true })[0]?.binding).toBe("RL_SHARE");
    expect(rateLimitRulesFor("GET", "/api/share/abc")).toEqual([]);
    expect(rateLimitRulesFor("GET", "/api/health")).toEqual([]);
  });
});

describe("rate limit middleware", () => {
  it("returns 429 with Retry-After once the per-email limiter is exhausted", async () => {
    const app = makeApp();
    const env = { RL_LOGIN_IP: fakeLimiter(100), RL_LOGIN_EMAIL: fakeLimiter(2) } as unknown as EnvBindings;
    expect((await app.fetch(loginReq(), env)).status).toBe(200);
    expect((await app.fetch(loginReq(), env)).status).toBe(200);
    const blocked = await app.fetch(loginReq(), env);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("60");
    // A different email from the same IP is still allowed.
    expect((await app.fetch(loginReq("b@example.com"), env)).status).toBe(200);
  });

  it("keys MCP limits by a hash of the bearer token, never the raw token", async () => {
    const app = makeApp();
    const limiter = fakeLimiter(1);
    const env = { RL_MCP: limiter } as unknown as EnvBindings;
    const req = () =>
      new Request("https://ads.example/mcp", { method: "POST", headers: { authorization: "Bearer secret-token-123" } });
    expect((await app.fetch(req(), env)).status).toBe(200);
    expect((await app.fetch(req(), env)).status).toBe(429);
    expect(limiter.keys.every((k) => !k.includes("secret-token-123"))).toBe(true);
  });

  it("is a no-op when no rate limit bindings exist", async () => {
    const app = makeApp();
    const env = {} as EnvBindings;
    for (let i = 0; i < 20; i++) expect((await app.fetch(loginReq(), env)).status).toBe(200);
  });

  it("fails open when a limiter throws", async () => {
    const broken = { limit: async () => Promise.reject(new Error("down")) } as unknown as RateLimit;
    const decision = await evaluateRateLimits(
      { RL_SIGNUP: broken },
      rateLimitRulesFor("POST", "/api/auth/signup"),
      async () => "1.2.3.4",
    );
    expect(decision.limited).toBe(false);
  });
});
