// Shared HTTP layer for ad/analytics platform APIs. Classifies failures so the sync
// orchestrator knows whether to ask the user to reconnect, back off, or retry.

export class PlatformAuthError extends Error {
  constructor(platform: string, message: string) {
    super(`${platform}: ${message}`);
    this.name = "PlatformAuthError";
  }
}

export class PlatformRateLimitError extends Error {
  readonly retryAfterSec: number;
  constructor(platform: string, message: string, retryAfterSec = 60) {
    super(`${platform}: ${message}`);
    this.name = "PlatformRateLimitError";
    this.retryAfterSec = retryAfterSec;
  }
}

export class PlatformApiError extends Error {
  readonly status: number;
  constructor(platform: string, status: number, message: string) {
    super(`${platform}: ${message} (HTTP ${status})`);
    this.name = "PlatformApiError";
    this.status = status;
  }
}

// Meta error codes: 190 = invalid/expired token, 102 = session, 10/200-299 = permission.
const META_AUTH_CODES = new Set([102, 190]);
const META_RATE_CODES = new Set([4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008, 80009, 80014]);

function extractMessage(body: unknown): { message: string; code?: number } {
  if (!body || typeof body !== "object") return { message: "Unexpected response" };
  const b = body as Record<string, unknown>;
  const err = b.error;
  if (err && typeof err === "object") {
    const e = err as Record<string, unknown>;
    return {
      message: String(e.message ?? e.error_user_msg ?? e.status ?? "Request failed"),
      code: typeof e.code === "number" ? e.code : undefined,
    };
  }
  if (typeof err === "string") {
    return { message: String(b.error_description ?? err) };
  }
  if (typeof b.message === "string") {
    return { message: b.message, code: typeof b.code === "number" ? b.code : undefined };
  }
  return { message: "Request failed" };
}

export async function fetchJson<T>(
  platform: string,
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { message: text.slice(0, 300) };
  }

  if (res.ok) {
    // TikTok and some others return HTTP 200 with an error code in the body.
    if (body && typeof body === "object" && "code" in body && platform === "TikTok") {
      const code = Number((body as { code: unknown }).code);
      if (code !== 0) {
        const msg = String((body as { message?: unknown }).message ?? "TikTok API error");
        if ([40001, 40100, 40102, 40104, 40105].includes(code)) throw new PlatformAuthError(platform, msg);
        if ([40016, 50002, 51021, 51022].includes(code) || /rate|limit|qps/i.test(msg)) {
          throw new PlatformRateLimitError(platform, msg);
        }
        throw new PlatformApiError(platform, 200, `${msg} [code ${code}]`);
      }
    }
    return body as T;
  }

  const { message, code } = extractMessage(body);
  const retryAfter = Number(res.headers.get("retry-after") || 60);
  if (res.status === 401 || (code !== undefined && META_AUTH_CODES.has(code))) {
    throw new PlatformAuthError(platform, message);
  }
  if (res.status === 429 || (code !== undefined && META_RATE_CODES.has(code))) {
    throw new PlatformRateLimitError(platform, message, Number.isFinite(retryAfter) ? retryAfter : 60);
  }
  if (res.status === 403 && /token|auth|permission|scope/i.test(message)) {
    throw new PlatformAuthError(platform, message);
  }
  throw new PlatformApiError(platform, res.status, message);
}
