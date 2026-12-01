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
