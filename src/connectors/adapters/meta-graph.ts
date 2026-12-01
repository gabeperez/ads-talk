import { fetchJson } from "../http.ts";

// Single source of truth for the Meta Graph / Marketing API version.
// v26.0 shipped 2026-07-29 (developers.facebook.com/docs/graph-api/changelog/version26.0).
export const META_GRAPH_VERSION = "v26.0";
export const META_GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`;

export function metaActId(accountId: string): string {
  return accountId.startsWith("act_") ? accountId : `act_${accountId}`;
}

interface Paged<T> {
  data?: T[];
  paging?: { next?: string; cursors?: { after?: string } };
}

// Follows paging.next until exhausted or maxPages is reached.
export async function metaGetAll<T>(
  url: string,
  accessToken: string,
  maxPages = 40,
): Promise<{ rows: T[]; pages: Array<Paged<T>> }> {
  const rows: T[] = [];
  const pages: Array<Paged<T>> = [];
  let next: string | undefined = url;
  let count = 0;
  while (next && count < maxPages) {
    const page: Paged<T> = await fetchJson<Paged<T>>("Meta", next, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    pages.push(page);
    rows.push(...(page.data ?? []));
    next = page.paging?.next;
    count++;
  }
  return { rows, pages };
}

export async function metaPost<T>(
  path: string,
  accessToken: string,
  params: Record<string, unknown>,
): Promise<T> {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    body.set(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  return fetchJson<T>("Meta", `${META_GRAPH_BASE}/${path.replace(/^\//, "")}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
}

export interface MetaAction {
  action_type: string;
  value: string;
}

// Meta reports the same purchase under several overlapping action types
// (omni_purchase includes purchase, which includes the pixel event). Count each
// event family once by taking the first type present in priority order.
const PURCHASE_TYPES = [
  "omni_purchase",
  "purchase",
  "offsite_conversion.fb_pixel_purchase",
  "onsite_web_purchase",
  "onsite_conversion.purchase",
];
const LEAD_TYPES = [
  "lead",
  "onsite_conversion.lead_grouped",
  "offsite_conversion.fb_pixel_lead",
  "onsite_conversion.lead",
];

function firstPresent(actions: MetaAction[], priority: string[]): number {
  for (const type of priority) {
    const hit = actions.find((a) => a.action_type === type);
    if (hit) return Number(hit.value) || 0;
  }
  return 0;
}

export function extractMetaConversions(
  actions: MetaAction[] | undefined,
  actionValues: MetaAction[] | undefined,
  customTypes?: string[],
): { conversions: number; revenue: number } {
  const acts = actions ?? [];
  const vals = actionValues ?? [];
  if (customTypes && customTypes.length > 0) {
    const set = new Set(customTypes);
    return {
      conversions: acts.filter((a) => set.has(a.action_type)).reduce((s, a) => s + (Number(a.value) || 0), 0),
      revenue: vals.filter((a) => set.has(a.action_type)).reduce((s, a) => s + (Number(a.value) || 0), 0),
    };
  }
  return {
    conversions: firstPresent(acts, PURCHASE_TYPES) + firstPresent(acts, LEAD_TYPES),
    revenue: firstPresent(vals, PURCHASE_TYPES),
  };
}

export function sumActionType(actions: MetaAction[] | undefined, type: string): number {
  return (actions ?? []).filter((a) => a.action_type === type).reduce((s, a) => s + (Number(a.value) || 0), 0);
}

// ---------------------------------------------------------------------------
// Write-path helpers used by campaign launches. Unlike fetchJson these keep
// Meta's user-facing error fields (error_user_title / error_user_msg), which
// explain validation failures far better than error.message alone.
// ---------------------------------------------------------------------------

const META_TOKEN_ERROR_CODES = new Set([102, 190]);

export class MetaApiError extends Error {
  readonly status: number;
  readonly code?: number;
  readonly subcode?: number;
  readonly fbtraceId?: string;
  readonly isAuthError: boolean;
  constructor(params: { status: number; message: string; code?: number; subcode?: number; fbtraceId?: string }) {
    super(params.message);
    this.name = "MetaApiError";
    this.status = params.status;
    this.code = params.code;
    this.subcode = params.subcode;
    this.fbtraceId = params.fbtraceId;
    this.isAuthError =
      params.status === 401 || (params.code !== undefined && META_TOKEN_ERROR_CODES.has(params.code));
  }
}

function describeMetaError(status: number, body: unknown): MetaApiError {
  const raw = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  const err: Record<string, unknown> = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const base = typeof err.message === "string" ? err.message : `Request failed (HTTP ${status})`;
  const title = typeof err.error_user_title === "string" ? err.error_user_title : "";
  const userMsg = typeof err.error_user_msg === "string" ? err.error_user_msg : "";
  const friendly = title && userMsg ? `${title}: ${userMsg}` : title || userMsg;
  const code = typeof err.code === "number" ? err.code : undefined;
  const subcode = typeof err.error_subcode === "number" ? err.error_subcode : undefined;
  const codes = code !== undefined ? ` [code ${code}${subcode !== undefined ? `/${subcode}` : ""}]` : "";
  return new MetaApiError({
    status,
    message: `Meta: ${[friendly, base].filter(Boolean).join(" | ")}${codes}`,
    code,
    subcode,
    fbtraceId: typeof err.fbtrace_id === "string" ? err.fbtrace_id : undefined,
  });
}

function encodeMetaParams(params: Record<string, unknown>): URLSearchParams {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    out.set(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  return out;
}

export async function metaRequest<T>(
  method: "GET" | "POST" | "DELETE",
  path: string,
  accessToken: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const encoded = encodeMetaParams(params);
  let url = `${META_GRAPH_BASE}/${path.replace(/^\//, "")}`;
  const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
  const init: RequestInit = { method, headers };
  if (method === "POST") {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = encoded.toString();
  } else if ([...encoded.keys()].length > 0) {
    url += `${url.includes("?") ? "&" : "?"}${encoded.toString()}`;
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { error: { message: text.slice(0, 300) } };
  }
  if (!res.ok || (body && typeof body === "object" && "error" in body)) {
    throw describeMetaError(res.status, body);
  }
  return body as T;
}

// Meta budgets are integers in the account currency's minimum denomination. Most currencies
// use an offset of 100 (cents); the ones below use an offset of 1.
// Source: developers.facebook.com/docs/marketing-api/currencies
export const META_OFFSET_ONE_CURRENCIES = new Set([
  "CLP",
  "COP",
  "CRC",
  "HUF",
  "ISK",
  "IDR",
  "JPY",
  "KRW",
  "PYG",
  "TWD",
  "VND",
]);

export function toMetaMinorUnits(amount: number, currency: string): number {
  return Math.round(amount * (META_OFFSET_ONE_CURRENCIES.has(currency.toUpperCase()) ? 1 : 100));
}

export function fromMetaMinorUnits(minor: number, currency: string): number {
  return minor / (META_OFFSET_ONE_CURRENCIES.has(currency.toUpperCase()) ? 1 : 100);
}

export function metaAdsManagerCampaignUrl(accountId: string, campaignId: string): string {
  const act = accountId.replace(/^act_/, "");
  return `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${encodeURIComponent(act)}&selected_campaign_ids=${encodeURIComponent(campaignId)}`;
}
