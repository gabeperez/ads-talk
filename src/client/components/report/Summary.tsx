import { Lightbulb } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import type { DailyPoint, MetricSet, ReportResponse } from "../../../core/report-types.ts";
import { efficiencyPace } from "../../../core/report-insights.ts";
import { deltaPct, deltaTone, formatDelta, money, toneColor } from "./format.ts";
import { fmtMetric, type MetricDef, METRICS } from "./metrics.ts";
import { InfoTip, Sparkline } from "./ui.tsx";

export function BottomLine({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <section
      aria-label="Bottom line"
      className="studio-surface report-section flex gap-3 p-4 sm:p-5"
      style={{ borderLeft: "4px solid var(--brand-teal)" }}
    >
      <Lightbulb size={22} aria-hidden="true" className="mt-0.5 shrink-0" style={{ color: "var(--brand-teal)" }} />
      <div>
        <h2 className="font-display text-lg font-medium">Bottom line</h2>
        <ul className="mt-1.5 space-y-1 text-sm leading-relaxed">
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function BudgetBand({ report, workspaceId }: { report: ReportResponse; workspaceId: string }) {
  const b = report.budget;
  const c = report.currency;
  if (b.monthlyTarget === null || b.monthlyTarget <= 0) {
    return (
      <p className="no-print text-xs" style={{ color: "var(--ink-secondary)" }}>
        No monthly budget set.{" "}
        <Link to={`/w/${workspaceId}/settings`} className="font-semibold underline" style={{ color: "var(--brand-teal)" }}>
          Set a monthly budget in Settings
        </Link>{" "}
        to track spend against it here.
      </p>
    );
  }
  const used = (b.monthSpend / b.monthlyTarget) * 100;
  const projectedPct = (b.projectedMonthSpend / b.monthlyTarget) * 100;
  const left = b.monthlyTarget - b.monthSpend;
  const over = left < 0;
  const projectedOver = b.projectedMonthSpend > b.monthlyTarget;
  const [y, m] = b.month.split("-").map(Number);
  const monthName = new Date(Date.UTC(y || 2000, (m || 1) - 1, 1)).toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  const barColor = over ? "var(--status-danger)" : projectedOver ? "var(--status-warning)" : "var(--brand-teal)";
  return (
    <section aria-label="Monthly budget" className="studio-surface report-section p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-lg font-medium">
          {monthName} budget{" "}
          <InfoTip text="Uses the workspace monthly budget from Settings and the spend of the accounts and campaigns selected above. It always covers the calendar month of the end date, not the date range." />
        </h2>
        <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
          Day {b.daysElapsed} of {b.daysInMonth}
        </p>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Cell label="Budget" value={money(b.monthlyTarget, c)} />
        <Cell label="Spent so far" value={money(b.monthSpend, c)} sub={`${used.toFixed(1)}% used`} />
        <Cell
          label={over ? "Over budget by" : "Remaining"}
          value={money(Math.abs(left), c)}
          tone={over ? "var(--status-danger)" : undefined}
        />
        <Cell
          label="Projected month spend"
          value={money(b.projectedMonthSpend, c)}
          sub={`${projectedPct.toFixed(0)}% of budget at the current daily pace`}
          tone={projectedOver ? "var(--status-warning)" : undefined}
        />
      </div>
      <div
        className="mt-3 h-2.5 w-full overflow-hidden rounded-full"
        style={{ backgroundColor: "var(--bg-sunken)" }}
        role="progressbar"
        aria-label="Budget used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, Math.round(used))}
      >
        <div className="h-full rounded-full" style={{ width: `${Math.min(100, used)}%`, backgroundColor: barColor }} />
      </div>
    </section>
  );
}

function Cell({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div>
      <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
        {label}
      </p>
      <p className="font-mono-num text-lg font-medium" style={{ color: tone }}>
        {value}
      </p>
      {sub && (
        <p className="text-xs" style={{ color: tone ?? "var(--ink-secondary)" }}>
          {sub}
        </p>
      )}
    </div>
  );
}

function sparkFor(def: MetricDef, daily: DailyPoint[]): number[] {
  const k = def.key;
  if (k in (daily[0] ?? {})) return daily.map((d) => Number((d as unknown as Record<string, number>)[k] ?? 0));
  // Ratios: compute per day.
  return daily.map((d) => {
    if (k === "cpa") return d.conversions > 0 ? d.spend / d.conversions : 0;
    if (k === "roas") return d.spend > 0 ? d.revenue / d.spend : 0;
    if (k === "ctr") return d.impressions > 0 ? (d.clicks * 100) / d.impressions : 0;
    return 0;
  });
}

export function KpiStrip({ report, caption }: { report: ReportResponse; caption: string }) {
  const t = report.totals;
  const p = report.previous;
  const defs: MetricDef[] = [
    METRICS.spend!,
    METRICS.impressions!,
    METRICS.reach!,
    METRICS.clicks!,
    ...(t.landingPageViews > 0 || (p?.landingPageViews ?? 0) > 0 ? [METRICS.landingPageViews!] : []),
    METRICS.conversions!,
    METRICS.cpa!,
    ...(t.revenue > 0 ? [METRICS.roas!] : []),
    ...(report.web.hasData ? [METRICS.sessions!] : []),
  ];
  return (
    <section aria-label="Key metrics" className="report-section space-y-2">
      <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
        {caption}
      </p>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {defs.map((def) => {
          const cur = t[def.key] as number;
          const available = !def.available || def.available(t);
          const prevAvailable = p && (!def.available || def.available(p));
          const d = available && prevAvailable ? deltaPct(cur, p![def.key] as number) : null;
          const tone = deltaTone(d, def.higherIsBetter);
          const prevText = p ? fmtMetric(def, p, report.currency) : null;
          return (
            <li key={def.key} className="studio-surface flex flex-col p-3.5" title={prevText ? `Previous period: ${prevText}` : undefined}>
              <p className="flex items-center gap-1 text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>
                {def.label}
                <InfoTip text={def.tip} />
              </p>
              <p className="mt-1 font-mono-num text-xl font-medium sm:text-2xl">{fmtMetric(def, t, report.currency)}</p>
              <div className="mt-auto flex items-end justify-between gap-2 pt-1">
                <span className="font-mono-num text-xs font-semibold" style={{ color: toneColor(tone) }}>
                  {d === null ? (p ? "no prior data" : "") : formatDelta(d)}
                  {prevText && <span className="sr-only">. Previous period: {prevText}</span>}
                </span>
                <Sparkline values={sparkFor(def, report.daily)} width={72} height={24} />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function PaceCard({ cur, prev }: { cur: MetricSet; prev: MetricSet | null }) {
  if (!prev) return null;
  // Shared with the bottom line so both say the same thing.
  const rows = efficiencyPace(cur, prev).filter((r): r is typeof r & { change: number } => r.change !== null);
  if (rows.length === 0) return null;
  const improving = rows.filter((r) => r.change > 0.5).length;
  const verdict =
    improving === rows.length
      ? `Improving on all ${rows.length}`
      : improving === 0
        ? `Slipping on all ${rows.length}`
        : `Improving on ${improving} of ${rows.length}`;
  const spendChange = deltaPct(cur.spend, prev.spend);
  return (
    <section aria-label="Efficiency pace" className="studio-surface report-section p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-lg font-medium">
          Pace <InfoTip text="Output per unit of spend now, compared with the previous period. This removes the effect of spending more or less, so you can see whether each dollar is working harder." />
        </h2>
        <p className="text-sm font-semibold" style={{ color: improving * 2 >= rows.length ? "var(--status-positive)" : "var(--status-danger)" }}>
          {verdict}
        </p>
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {rows.map((r) => {
          const d = r.change;
          const tone = deltaTone(d, true);
          return (
            <li key={r.key} className="studio-sunken p-2.5">
              <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                {r.label} per unit spent
              </p>
              <p className="font-mono-num text-base font-semibold" style={{ color: toneColor(tone) }}>
                {formatDelta(d)}
              </p>
            </li>
          );
        })}
      </ul>
      {spendChange !== null && (
        <p className="mt-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
          Spend changed {formatDelta(spendChange)} between the two periods; these figures adjust for that.
        </p>
      )}
    </section>
  );
}
