import { fetchJson } from "./http.ts";

// Daily FX rates from Frankfurter (api.frankfurter.dev, no key, blended central-bank rates).
// Ad accounts report spend in their own currency; we convert each day's money values to
// the workspace currency at that day's rate so cross-account totals are meaningful.

const FX_BASE = "https://api.frankfurter.dev/v2/rates";

interface RateRow {
  date: string;
  base: string;
  quote: string;
  rate: number;
}

export type RateLookup = (date: string) => number | null;

// Returns a lookup of the rate to multiply `from` amounts by to get `to` amounts.
// Missing dates fall back to the latest earlier published rate in the range.
export async function loadDailyRates(
  from: string,
  to: string,
  startDate: string,
  endDate: string,
): Promise<RateLookup> {
  if (from === to) return () => 1;
  // Start a week early so the first days always have a prior rate to fall back on.
  const paddedStart = new Date(Date.parse(`${startDate}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  const url = `${FX_BASE}?from=${paddedStart}&to=${endDate}&base=${encodeURIComponent(from)}&quotes=${encodeURIComponent(to)}`;
  const rows = await fetchJson<RateRow[]>("Frankfurter FX", url);
  const sorted = (Array.isArray(rows) ? rows : [])
    .filter((r) => r.quote === to && Number.isFinite(r.rate) && r.rate > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  return (date: string) => {
    let best: number | null = null;
    for (const r of sorted) {
      if (r.date <= date) best = r.rate;
      else break;
    }
    return best;
  };
}

export interface FxConvertible {
  date: string;
  currency: string;
  spend?: number;
  revenue?: number;
}

export interface FxResult<T> {
  rows: Array<T & { nativeCurrency: string; nativeSpend: number; nativeRevenue: number; fxRate: number }>;
  unconverted: string[]; // currencies we could not convert (rows kept in native currency)
}

export async function convertToWorkspaceCurrency<T extends FxConvertible>(
  rows: T[],
  workspaceCurrency: string,
  rateLoader: typeof loadDailyRates = loadDailyRates,
): Promise<FxResult<T>> {
  const target = workspaceCurrency.toUpperCase();
  const byCurrency = new Map<string, T[]>();
  for (const r of rows) {
    const cur = (r.currency || target).toUpperCase();
    const list = byCurrency.get(cur) ?? [];
    list.push(r);
    byCurrency.set(cur, list);
  }

  const out: FxResult<T>["rows"] = [];
  const unconverted: string[] = [];
  for (const [cur, list] of byCurrency) {
    const dates = list.map((r) => r.date).sort();
    let lookup: RateLookup | null = null;
    try {
      lookup = await rateLoader(cur, target, dates[0]!, dates[dates.length - 1]!);
    } catch {
      lookup = null;
    }
    for (const r of list) {
      const rate = cur === target ? 1 : lookup?.(r.date) ?? null;
      const nativeSpend = Number(r.spend ?? 0);
      const nativeRevenue = Number(r.revenue ?? 0);
      if (rate === null) {
        if (!unconverted.includes(cur)) unconverted.push(cur);
        out.push({ ...r, nativeCurrency: cur, nativeSpend, nativeRevenue, fxRate: 0 });
        continue;
      }
      out.push({
        ...r,
        currency: target,
        spend: nativeSpend * rate,
        revenue: nativeRevenue * rate,
        nativeCurrency: cur,
        nativeSpend,
        nativeRevenue,
        fxRate: rate,
      });
    }
  }
  return { rows: out, unconverted };
}
