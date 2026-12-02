import type { Context, Next } from "hono";
import { EnvelopeVault, sha256Hex } from "../core/crypto.ts";
import type { EnvBindings } from "../core/types.ts";
import { AccessDeniedError, WorkspaceDB } from "../core/workspace-db.ts";

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  emailVerified?: boolean;
}

export const SESSION_COOKIE = "adstalk_session";

// Redacts sensitive fields before structured logging.
export function redactForLog(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(redactForLog);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const lower = k.toLowerCase();
    if (
      lower.includes("token") ||
      lower.includes("secret") ||
      lower.includes("password") ||
      lower.includes("authorization") ||
      lower.includes("apikey") ||
      lower.includes("api_key") ||
      lower.includes("cookie")
    ) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = redactForLog(v);
    }
  }
  return out;
}

export function getVault(env: EnvBindings, reqUrl?: string): EnvelopeVault {
  const isLocal = Boolean(
    reqUrl?.startsWith("http://localhost") ||
      reqUrl?.startsWith("http://127.0.0.1") ||
      env.APP_BASE_URL?.startsWith("http://localhost"),
  );
  const kek =
    env.MASTER_KEK_V1 ||
    (isLocal ? "local-dev-only-master-kek-never-use-in-prod-32b" : "");
  if (!kek) {
    throw new Error("MASTER_KEK_V1 secret is not configured in Cloudflare Workers Secrets");
  }
  return new EnvelopeVault(kek, env.MASTER_KEK_VERSION || "v1");
}

export function parseCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

export const SESSION_TTL_SEC = 60 * 60 * 24 * 30;
// Active sessions are pushed forward at most once a day, so a daily user stays signed in.
const SESSION_RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

// Scope the cookie to the app's base domain (ads.gabe.social) so it also covers
// www.ads.gabe.social. Local and preview hosts keep a host-only cookie.
export function sessionCookieDomain(requestUrl: string, appBaseUrl?: string): string | null {
  if (!appBaseUrl) return null;
  try {
    const host = new URL(requestUrl).hostname;
    const base = new URL(appBaseUrl).hostname;
    return host === base || host.endsWith(`.${base}`) ? base : null;
  } catch {
    return null;
  }
}

export function buildSessionCookie(
  token: string,
  isSecure: boolean,
  maxAgeSec = SESSION_TTL_SEC,
  domain: string | null = null,
): string {
  const attrs = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`,
  ];
  if (domain) attrs.push(`Domain=${domain}`);
  if (isSecure) attrs.push("Secure");
  return attrs.join("; ");
}

export function clearSessionCookie(isSecure: boolean, domain: string | null = null): string {
  const attrs = [`${SESSION_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (domain) attrs.push(`Domain=${domain}`);
  if (isSecure) attrs.push("Secure");
  return attrs.join("; ");
}

// Sets the session cookie for this request's host. When it is domain-scoped, the older
// host-only cookie is expired so the browser does not keep two copies.
export function setSessionCookie(c: Context<{ Bindings: EnvBindings }>, token: string): void {
  const secure = c.req.url.startsWith("https://");
  const domain = sessionCookieDomain(c.req.url, c.env.APP_BASE_URL);
  c.header("Set-Cookie", buildSessionCookie(token, secure, SESSION_TTL_SEC, domain), { append: true });
  if (domain) c.header("Set-Cookie", clearSessionCookie(secure), { append: true });
}

export function clearSessionCookies(c: Context<{ Bindings: EnvBindings }>): void {
  const secure = c.req.url.startsWith("https://");
  const domain = sessionCookieDomain(c.req.url, c.env.APP_BASE_URL);
  c.header("Set-Cookie", clearSessionCookie(secure), { append: true });
  if (domain) c.header("Set-Cookie", clearSessionCookie(secure, domain), { append: true });
}

export async function getSessionUser(c: Context<{ Bindings: EnvBindings }>): Promise<AuthUser | null> {
  const rawToken = parseCookie(c.req.header("cookie"), SESSION_COOKIE);
  if (!rawToken) return null;
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date();

  const row = await c.env.DB.prepare(
    `SELECT s.id AS session_id, s.expires_at, u.id, u.email, u.display_name, u.email_verified_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.deleted_at IS NULL`,
  )
    .bind(tokenHash, now.toISOString())
    .first<{
      session_id: string;
      expires_at: string;
      id: string;
      email: string;
      display_name: string;
      email_verified_at: string | null;
    }>();

  if (!row) return null;

  // Sliding expiry: renew at most once a day, so the session lasts 30 days from last use.
  const renewedAt = Date.parse(row.expires_at) - SESSION_TTL_SEC * 1000;
  if (now.getTime() - renewedAt > SESSION_RENEW_AFTER_MS) {
    const expiresAt = new Date(now.getTime() + SESSION_TTL_SEC * 1000).toISOString();
    await c.env.DB.prepare(`UPDATE sessions SET expires_at = ? WHERE id = ?`).bind(expiresAt, row.session_id).run();
    setSessionCookie(c, rawToken);
  }

  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    emailVerified: Boolean(row.email_verified_at),
  };
}

export async function requireUser(c: Context<{ Bindings: EnvBindings }>): Promise<AuthUser> {
  const user = await getSessionUser(c);
  if (!user) {
    throw new AccessDeniedError("Authentication required");
  }
  return user;
}

export async function openWorkspaceForUser(
  c: Context<{ Bindings: EnvBindings }>,
  workspaceId: string,
): Promise<{ user: AuthUser; wdb: WorkspaceDB }> {
  const user = await requireUser(c);
  const wdb = await WorkspaceDB.open(c.env.DB, {
    userId: user.id,
    userEmail: user.email,
    workspaceId,
    actorClient: "web",
  });
  return { user, wdb };
}

export async function verifyTurnstile(env: EnvBindings, token: string | undefined, ip: string | undefined): Promise<boolean> {
  if (!env.TURNSTILE_SECRET_KEY) return true; // Local dev / self-host without Turnstile
  if (!token) return false;
  const form = new URLSearchParams();
  form.set("secret", env.TURNSTILE_SECRET_KEY);
  form.set("response", token);
  if (ip) form.set("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: form,
  });
  const json = (await res.json()) as { success?: boolean };
  return Boolean(json.success);
}

// Session token hash for the current request, used to keep the current session alive
// when other sessions are revoked.
export async function getSessionTokenHash(c: Context<{ Bindings: EnvBindings }>): Promise<string | null> {
  const rawToken = parseCookie(c.req.header("cookie"), SESSION_COOKIE);
  return rawToken ? sha256Hex(rawToken) : null;
}

export async function securityHeadersMiddleware(c: Context<{ Bindings: EnvBindings }>, next: Next) {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (c.req.url.startsWith("https://")) {
    c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}

export async function csrfOriginCheck(c: Context<{ Bindings: EnvBindings }>, next: Next) {
  const method = c.req.method.toUpperCase();
  const path = new URL(c.req.url).pathname;
  // Exempt endpoints that external clients call server-to-server with bearer tokens or client
  // credentials (never cookies). The cookie-authenticated consent POST (/oauth/authorize) is NOT
  // exempt and additionally carries a session-bound CSRF token.
  if (
    ["GET", "HEAD", "OPTIONS"].includes(method) ||
    path === "/mcp" ||
    path === "/oauth/token" ||
    path === "/oauth/register" ||
    path === "/oauth/revoke" ||
    path.startsWith("/api/legal/")
  ) {
    return next();
  }
  const origin = c.req.header("origin");
  if (origin) {
    const requestOrigin = new URL(c.req.url).origin;
    const configuredOrigin = c.env.APP_BASE_URL ? new URL(c.env.APP_BASE_URL).origin : requestOrigin;
    if (origin !== requestOrigin && origin !== configuredOrigin) {
      return c.json({ error: "Cross-origin request blocked by CSRF policy" }, 403);
    }
  }
  return next();
}
