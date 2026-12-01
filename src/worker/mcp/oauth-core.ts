import { z } from "zod";
import { sha256Base64Url, timingSafeEqual } from "../../core/crypto.ts";

// Pure OAuth 2.1 helpers (no I/O) so they can be unit tested directly.

export const ACCESS_TOKEN_TTL_SEC = 60 * 60; // 1 hour
export const REFRESH_TOKEN_TTL_SEC = 60 * 24 * 60 * 60; // 60 days
export const AUTH_CODE_TTL_SEC = 5 * 60;

export const MCP_SCOPES = ["read", "draft"] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export const TOKEN_ENDPOINT_AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"] as const;
export type TokenEndpointAuthMethod = (typeof TOKEN_ENDPOINT_AUTH_METHODS)[number];

export const MAX_REDIRECT_URIS = 10;
export const MAX_REDIRECT_URI_LENGTH = 2000;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

// Validates one redirect URI at registration time: https anywhere, or http only on loopback.
export function validateRegistrationRedirectUri(raw: string): Result<string> {
  if (typeof raw !== "string" || raw.length === 0) return { ok: false, error: "redirect_uri must be a non-empty string" };
  if (raw.length > MAX_REDIRECT_URI_LENGTH) {
    return { ok: false, error: `redirect_uri exceeds ${MAX_REDIRECT_URI_LENGTH} characters` };
  }
  if (raw.includes("#")) return { ok: false, error: "redirect_uri must not contain a fragment" };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: `redirect_uri is not an absolute URL: ${raw}` };
  }
  if (url.username || url.password) return { ok: false, error: "redirect_uri must not contain credentials" };
  if (url.protocol === "https:") {
    if (!url.hostname) return { ok: false, error: "redirect_uri must include a host" };
    return { ok: true, value: raw };
  }
  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) {
    return { ok: true, value: raw };
  }
  return {
    ok: false,
    error: "redirect_uri must use https, or http on localhost / 127.0.0.1 for native clients",
  };
}

export function isLoopbackRedirect(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

// Exact string match against the registered list. For loopback http redirects the port
// is ignored (RFC 8252 section 7.3), because native clients bind an ephemeral port.
export function matchRedirectUri(requested: string, registered: string[]): boolean {
  if (!requested || requested.includes("#")) return false;
  if (registered.includes(requested)) return true;
  if (!isLoopbackRedirect(requested)) return false;
  const req = new URL(requested);
  return registered.some((r) => {
    if (!isLoopbackRedirect(r)) return false;
    const reg = new URL(r);
    return reg.hostname === req.hostname && reg.pathname === req.pathname && reg.search === req.search;
  });
}

export const RegistrationRequestSchema = z
  .object({
    redirect_uris: z
      .array(z.string())
      .min(1, "At least one redirect_uri is required")
      .max(MAX_REDIRECT_URIS, `At most ${MAX_REDIRECT_URIS} redirect_uris are allowed`),
    client_name: z.string().max(500).optional(),
    token_endpoint_auth_method: z.string().max(100).optional(),
    grant_types: z.array(z.string().max(100)).max(10).optional(),
    response_types: z.array(z.string().max(100)).max(10).optional(),
    scope: z.string().max(1000).optional(),
  })
  .passthrough();

export interface ValidatedRegistration {
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: TokenEndpointAuthMethod;
}

export function validateRegistration(body: unknown): Result<ValidatedRegistration> & { errorCode?: string } {
  const parsed = RegistrationRequestSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const field = first?.path.join(".") || "body";
    const isRedirect = first?.path[0] === "redirect_uris";
    return {
      ok: false,
      errorCode: isRedirect ? "invalid_redirect_uri" : "invalid_client_metadata",
      error: `${field}: ${first?.message ?? "invalid"}`,
    };
  }
  const data = parsed.data;
  const redirectUris: string[] = [];
  for (const uri of data.redirect_uris) {
    const check = validateRegistrationRedirectUri(uri);
    if (!check.ok) return { ok: false, errorCode: "invalid_redirect_uri", error: check.error };
    if (!redirectUris.includes(check.value)) redirectUris.push(check.value);
  }

  const method = (data.token_endpoint_auth_method ?? "none") as TokenEndpointAuthMethod;
  if (!TOKEN_ENDPOINT_AUTH_METHODS.includes(method)) {
    return {
      ok: false,
      errorCode: "invalid_client_metadata",
      error: `token_endpoint_auth_method must be one of: ${TOKEN_ENDPOINT_AUTH_METHODS.join(", ")}`,
    };
  }
  if (data.grant_types && data.grant_types.some((g) => g !== "authorization_code" && g !== "refresh_token")) {
    return {
      ok: false,
      errorCode: "invalid_client_metadata",
      error: "grant_types may only contain authorization_code and refresh_token",
    };
  }
  if (data.response_types && data.response_types.some((r) => r !== "code")) {
    return { ok: false, errorCode: "invalid_client_metadata", error: "response_types may only contain code" };
  }

  return {
    ok: true,
    value: {
      clientName: sanitizeClientName(data.client_name),
      redirectUris,
      tokenEndpointAuthMethod: method,
    },
  };
}

export function sanitizeClientName(input: string | undefined): string {
  // Strip control and bidi-override characters so a client cannot spoof the consent text.
  const cleaned = (input ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "Unnamed MCP client";
}

// RFC 7636: verifier is 43-128 chars from the unreserved set.
const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE_RE = /^[A-Za-z0-9\-_]{43}$/;

export function isValidCodeChallenge(challenge: string | null | undefined, method: string | null | undefined): boolean {
  return method === "S256" && typeof challenge === "string" && CHALLENGE_RE.test(challenge);
}

export async function verifyPkceS256(verifier: string | undefined, challenge: string | null): Promise<boolean> {
  if (!verifier || !challenge || !VERIFIER_RE.test(verifier)) return false;
  const derived = await sha256Base64Url(verifier);
  return timingSafeEqual(derived, challenge);
}

// RFC 8707 resource indicator: accept the canonical MCP URL (or the bare origin), ignoring a
// trailing slash and case in scheme and host. Returns the canonical value or null.
export function normalizeResource(raw: string | null | undefined, baseUrl: string): string | null | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.hash || raw.includes("#")) return null;
  const base = new URL(baseUrl);
  if (url.origin.toLowerCase() !== base.origin.toLowerCase()) return null;
  const path = url.pathname.replace(/\/+$/, "");
  if (url.search) return null;
  if (path === "" || path === "/mcp") return `${base.origin}/mcp`;
  return null;
}

export function parseScopeParam(raw: string | null | undefined): McpScope | null {
  if (!raw) return null;
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.includes("draft")) return "draft";
  if (parts.includes("read")) return "read";
  return null;
}

export function parseBasicAuth(header: string | undefined): { clientId: string; clientSecret: string } | null {
  if (!header || !/^basic /i.test(header)) return null;
  try {
    const decoded = atob(header.slice(6).trim());
    const idx = decoded.indexOf(":");
    if (idx < 0) return null;
    return {
      clientId: decodeURIComponent(decoded.slice(0, idx)),
      clientSecret: decodeURIComponent(decoded.slice(idx + 1)),
    };
  } catch {
    return null;
  }
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
