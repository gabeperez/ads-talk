export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
}

export interface WorkspaceLabel {
  name: string;
  tone: "teal" | "orange" | "stone" | "ochre" | "plum";
}

export interface WorkspaceSummary {
  id: string;
  orgId: string;
  name: string;
  slug: string;
  labels: WorkspaceLabel[];
  currency: string;
  timezone: string;
  ingestEmailToken: string;
  allowedIngestSenders: string[];
  monthlyBudgetTarget: number | null;
  targetCpa: number | null;
  targetRoas: number | null;
  targetMer: number | null;
  role: "owner" | "admin" | "editor" | "viewer";
}

export class ApiError extends Error {
  status: number;
  details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  const headers = new Headers(init.headers);
  if (!isForm && init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { error: text || `HTTP ${res.status}` };
  }
  if (!res.ok) {
    throw new ApiError(res.status, String(data.error || `Request failed (${res.status})`), data.details);
  }
  return data as T;
}

export function formatMoney(amount: number, currency = "USD"): string {
  try {
    // Small amounts keep the currency's own minor units (cents for USD, none for JPY).
    const minor = new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: amount >= 1000 ? 0 : minor,
      maximumFractionDigits: amount >= 1000 ? 0 : minor,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(n);
}
