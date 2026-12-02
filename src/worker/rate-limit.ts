import type { Context, Next } from "hono";
import { sha256Hex } from "../core/crypto.ts";
import type { EnvBindings } from "../core/types.ts";
import { parseCookie, SESSION_COOKIE } from "./auth.ts";

export type RateLimitBindingName =
  | "RL_LOGIN_IP"
  | "RL_LOGIN_EMAIL"
  | "RL_SIGNUP"
  | "RL_ACCOUNT_EMAIL"
  | "RL_OAUTH"
  | "RL_MCP"
  | "RL_SHARE";

// What a limiter counts against. "email" reads the JSON body; "bearer" hashes the
// Authorization token; "session" uses the session cookie; "shareToken" the share link token.
export type RateLimitKeyKind = "ip" | "email" | "bearer" | "session" | "shareToken";

export interface RateLimitRule {
  binding: RateLimitBindingName;
  key: RateLimitKeyKind;
  // Period configured for the binding in cloudflare.config.ts, used for Retry-After.
  periodSec: 10 | 60;
}

const PERIOD: Record<RateLimitBindingName, 10 | 60> = {
  RL_LOGIN_IP: 60,
  RL_LOGIN_EMAIL: 60,
  RL_SIGNUP: 60,
  RL_ACCOUNT_EMAIL: 60,
  RL_OAUTH: 60,
  RL_MCP: 60,
  RL_SHARE: 60,
};

function rule(binding: RateLimitBindingName, key: RateLimitKeyKind): RateLimitRule {
  return { binding, key, periodSec: PERIOD[binding] };
}

// Pure route table: which limiters apply to a request. Empty means not rate limited.
export function rateLimitRulesFor(method: string, path: string, headers: { sharePasscode?: boolean } = {}): RateLimitRule[] {
  const m = method.toUpperCase();
  if (m === "POST" && path === "/api/auth/login") return [rule("RL_LOGIN_IP", "ip"), rule("RL_LOGIN_EMAIL", "email")];
  if (m === "POST" && path === "/api/auth/signup") return [rule("RL_SIGNUP", "ip")];
  if (m === "POST" && path === "/api/auth/password/forgot") {
    return [rule("RL_ACCOUNT_EMAIL", "ip"), rule("RL_ACCOUNT_EMAIL", "email")];
  }
  if (m === "POST" && path === "/api/auth/password/reset") return [rule("RL_LOGIN_IP", "ip")];
  if (m === "POST" && path === "/api/auth/verify-email/resend") return [rule("RL_ACCOUNT_EMAIL", "session")];
  if (m === "POST" && (path === "/api/account/delete" || path === "/api/auth/password/change")) {
    return [rule("RL_LOGIN_IP", "session")];
  }
  if (path === "/oauth/register" || path === "/oauth/token" || path === "/oauth/authorize") {
    return m === "GET" && path !== "/oauth/authorize" ? [] : [rule("RL_OAUTH", "ip")];
  }
  if (path === "/mcp" || path.startsWith("/mcp/")) return [rule("RL_MCP", "bearer")];
  if (m === "GET" && path.startsWith("/api/share/") && headers.sharePasscode) {
    return [rule("RL_SHARE", "shareToken"), rule("RL_SHARE", "ip")];
  }
  return [];
}

export interface RateLimitDecision {
  limited: boolean;
  retryAfterSec?: number;
  binding?: RateLimitBindingName;
}

// Runs each applicable limiter. Missing bindings or keys are skipped so local dev and tests no-op.
export async function evaluateRateLimits(
  env: Partial<Record<RateLimitBindingName, RateLimit | undefined>>,
  rules: RateLimitRule[],
  resolveKey: (kind: RateLimitKeyKind) => Promise<string | null>,
): Promise<RateLimitDecision> {
  for (const r of rules) {
    const limiter = env[r.binding];
    if (!limiter) continue;
    const key = await resolveKey(r.key);
    if (!key) continue;
    try {
      const outcome = await limiter.limit({ key: `${r.binding}:${r.key}:${key}` });
      if (!outcome.success) return { limited: true, retryAfterSec: r.periodSec, binding: r.binding };
    } catch (err) {
      // A limiter outage should not take the app down; fail open and log.
      console.error(JSON.stringify({ level: "error", message: "rate limiter error", binding: r.binding, error: String(err) }));
    }
  }
  return { limited: false };
}

export async function rateLimitMiddleware(c: Context<{ Bindings: EnvBindings }>, next: Next) {
  const path = new URL(c.req.url).pathname;
  const rules = rateLimitRulesFor(c.req.method, path, { sharePasscode: Boolean(c.req.header("x-share-passcode")) });
  if (rules.length === 0) return next();

  let bodyEmail: string | null | undefined;
  const resolveKey = async (kind: RateLimitKeyKind): Promise<string | null> => {
    switch (kind) {
      case "ip":
        return c.req.header("cf-connecting-ip") || null;
      case "email": {
        if (bodyEmail === undefined) {
          bodyEmail = null;
          try {
            const body = (await c.req.raw.clone().json()) as { email?: unknown };
            if (typeof body.email === "string" && body.email.trim()) {
              bodyEmail = await sha256Hex(body.email.trim().toLowerCase());
            }
          } catch {
            bodyEmail = null;
          }
        }
        return bodyEmail;
      }
      case "bearer": {
        const auth = c.req.header("authorization") || "";
        if (auth.startsWith("Bearer ")) return sha256Hex(auth.slice(7).trim());
        return c.req.header("cf-connecting-ip") || null;
      }
      case "session": {
        const raw = parseCookie(c.req.header("cookie"), SESSION_COOKIE);
        if (raw) return sha256Hex(raw);
        return c.req.header("cf-connecting-ip") || null;
      }
      case "shareToken": {
        const token = path.slice("/api/share/".length);
        return token ? sha256Hex(token) : null;
      }
    }
  };

  const decision = await evaluateRateLimits(c.env, rules, resolveKey);
  if (decision.limited) {
    c.header("Retry-After", String(decision.retryAfterSec ?? 60));
    return c.json({ error: "Too many requests. Please wait a minute and try again." }, 429);
  }
  return next();
}
