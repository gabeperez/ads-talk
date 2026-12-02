import type { MetricSet, ReportResponse } from "./report-types.ts";

// Deterministic plain-English summary of a report. Every sentence is computed from the
// numbers in the report; a sentence is skipped when its inputs are missing.

const MIN_CONVERSIONS_FOR_CPA = 3;

function money(v: number, currency: string): string {
  const zeroDecimal = ["JPY", "KRW", "VND", "IDR", "CLP", "HUF", "ISK", "TWD", "PYG", "COP", "CRC"].includes(currency);
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: zeroDecimal ? 0 : 2,
      minimumFractionDigits: zeroDecimal ? 0 : 2,
    }).format(v);
  } catch {
    return `${v.toFixed(zeroDecimal ? 0 : 2)} ${currency}`;
  }
}

const count = (v: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(v);

export function pctChange(cur: number, prev: number): number | null {
  if (!(prev > 0)) return null;
  return ((cur - prev) / prev) * 100;
}

function pctText(p: number): string {
  const abs = Math.abs(p);
  return `${abs >= 10 ? abs.toFixed(0) : abs.toFixed(1)}%`;
}

export interface PaceMetric {
  key: "impressions" | "reach" | "clicks" | "landingPageViews" | "conversions";
  label: string;
  perUnitNow: number; // per 1,000 of spend
  perUnitBefore: number;
  change: number | null; // % change in output per unit spend; null when not comparable
}

const PACE_METRICS: Array<{ key: PaceMetric["key"]; label: string }> = [
  { key: "impressions", label: "Impressions" },
  { key: "reach", label: "Reach" },
  { key: "clicks", label: "Clicks" },
  { key: "landingPageViews", label: "Landing page views" },
  { key: "conversions", label: "Conversions" },
];

// Output per 1,000 of spend, now vs before. This removes the effect of spending more or
// less, so it shows whether each unit of money is working harder.
export function efficiencyPace(cur: MetricSet, prev: MetricSet | null): PaceMetric[] {
  return PACE_METRICS.map(({ key, label }) => {
    const now = cur.spend > 0 ? (cur[key] / cur.spend) * 1000 : 0;
    const before = prev && prev.spend > 0 ? (prev[key] / prev.spend) * 1000 : 0;
    const comparable = cur.spend > 0 && prev !== null && prev.spend > 0 && before > 0 && (cur[key] > 0 || prev[key] > 0);
    return {
      key,
      label,
      perUnitNow: now,
      perUnitBefore: before,
      change: comparable ? ((now - before) / before) * 100 : null,
    };
  });
}

export function buildBottomLine(report: ReportResponse): string[] {
  const out: string[] = [];
  const { totals: t, previous: p, currency } = report;
  const cmpLabel = report.compareRange?.label ?? "the previous period";

  // 1. Spend.
  if (t.spend > 0) {
    const ch = p ? pctChange(t.spend, p.spend) : null;
    if (ch === null) {
      out.push(`You spent ${money(t.spend, currency)} in this period.`);
    } else if (Math.abs(ch) < 0.5) {
      out.push(`You spent ${money(t.spend, currency)}, about the same as the ${cmpLabel}.`);
    } else {
      out.push(`You spent ${money(t.spend, currency)}, ${pctText(ch)} ${ch > 0 ? "more" : "less"} than the ${cmpLabel}.`);
    }
  }

  // 2. Conversions and CPA direction.
  if (t.conversions > 0) {
    let s = `Ads drove ${count(t.conversions)} conversion${t.conversions === 1 ? "" : "s"}`;
    if (t.spend > 0) s += ` at ${money(t.cpa, currency)} each`;
    if (p && p.conversions > 0 && p.cpa > 0 && t.cpa > 0) {
      const ch = pctChange(t.cpa, p.cpa)!;
      if (Math.abs(ch) >= 0.5) {
        s += `, ${ch < 0 ? "cheaper" : "more expensive"} than ${money(p.cpa, currency)} in the ${cmpLabel}`;
      }
    }
    out.push(`${s}.`);
    if (report.targets.cpa && t.cpa > 0) {
      const target = report.targets.cpa;
      out.push(
        t.cpa <= target
          ? `Cost per conversion is within the ${money(target, currency)} target.`
          : `Cost per conversion is ${pctText(pctChange(t.cpa, target)!)} above the ${money(target, currency)} target.`,
      );
    }
  } else if (t.spend > 0 && p && p.conversions > 0) {
    out.push(`No conversions were reported in this period, compared with ${count(p.conversions)} in the ${cmpLabel}.`);
  }

  // 3. Best and worst campaigns by CPA.
  const ranked = report.campaigns
    .filter((c) => c.metrics.conversions >= MIN_CONVERSIONS_FOR_CPA && c.metrics.spend > 0)
    .sort((a, b) => a.metrics.cpa - b.metrics.cpa);
  if (ranked.length >= 2) {
    const best = ranked[0]!;
    const worst = ranked.at(-1)!;
    out.push(
      `Most efficient campaign: ${best.name} at ${money(best.metrics.cpa, currency)} per conversion. Least efficient: ${worst.name} at ${money(worst.metrics.cpa, currency)}.`,
    );
  } else if (ranked.length === 1) {
    const only = ranked[0]!;
    out.push(`${only.name} is the only campaign with enough conversions to judge, at ${money(only.metrics.cpa, currency)} each.`);
  }

  // 4. Budget pace.
  const b = report.budget;
  if (b.monthlyTarget && b.monthlyTarget > 0 && b.monthSpend > 0) {
    const pctUsed = (b.monthSpend / b.monthlyTarget) * 100;
    const projectedPct = (b.projectedMonthSpend / b.monthlyTarget) * 100;
    const pace =
      projectedPct > 105
        ? `on pace to end the month ${pctText(projectedPct - 100)} over budget`
        : projectedPct < 90
          ? `on pace to finish ${pctText(100 - projectedPct)} under budget`
          : "on pace to land close to budget";
    out.push(
      `${monthName(b.month)}: ${money(b.monthSpend, currency)} spent of ${money(b.monthlyTarget, currency)} (${pctText(pctUsed)}) after ${b.daysElapsed} of ${b.daysInMonth} days, ${pace}.`,
    );
  }

  // 5. Spend-normalized efficiency.
  if (p) {
    // Same measures the Pace card shows; changes under 1% count as steady, not better or worse.
    const pace = efficiencyPace(t, p).filter((m) => m.change !== null);
    const clicks = pace.find((m) => m.key === "clicks");
    if (clicks && clicks.change !== null && Math.abs(clicks.change) >= 1) {
      out.push(
        `For every ${money(1000, currency)} spent you got ${pctText(clicks.change)} ${clicks.change > 0 ? "more" : "fewer"} clicks than in the ${cmpLabel}.`,
      );
    }
    const better = pace.filter((m) => (m.change ?? 0) >= 1).length;
    const worse = pace.filter((m) => (m.change ?? 0) <= -1).length;
    if (pace.length >= 3) {
      const steady = pace.length - better - worse;
      out.push(
        `Once spend differences are removed, efficiency improved on ${better} of ${pace.length} measures` +
          (worse > 0 ? `, slipped on ${worse}` : "") +
          (steady > 0 ? `, and held steady on ${steady}` : "") +
          ".",
      );
    }
  }

  // 6. Data freshness.
  const failed = report.freshness.failedAccounts;
  if (failed.length > 0) {
    const names = failed.slice(0, 2).map((f) => f.accountName).join(" and ");
    out.push(
      `${failed.length} account${failed.length === 1 ? "" : "s"} did not sync (${names}${failed.length > 2 ? ", and others" : ""}), so recent numbers may be missing.`,
    );
  } else if (report.freshness.syncingCount > 0) {
    out.push(`${report.freshness.syncingCount} account${report.freshness.syncingCount === 1 ? " is" : "s are"} still syncing; totals will grow as data lands.`);
  }

  return out;
}

function monthName(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
