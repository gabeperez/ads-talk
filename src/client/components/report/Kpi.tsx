import { ArrowDown, ArrowUp, Minus } from "@phosphor-icons/react";
import type { DailyPoint, ReportResponse } from "../../../core/report-types.ts";
import { longDate, metricDelta, money, num } from "./format.ts";
import { InfoTip, Sparkline } from "./ui.tsx";

export type MetricFamily = "spend" | "outcome" | "efficiency" | "reach" | "web" | "social";

export interface KpiCardProps {
  family: MetricFamily;
  label: string;
  tip?: string;
  value: string;
  sub?: string;
  delta?: { text: string; tone: "good" | "bad" | "flat" } | null;
  previous?: string | null; // previous-period value, for the hover title and screen readers
  spark?: number[];
  hero?: boolean;
}

export function KpiCard({ family, label, tip, value, sub, delta, previous, spark, hero }: KpiCardProps) {
  const accent = `var(--fam-${family})`;
  return (
    <li
      className={`kpi-card ${hero ? "kpi-hero" : ""}`}
      style={{ ["--kpi-accent" as string]: accent }}
      title={previous ? `Previous period: ${previous}` : undefined}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="kpi-label flex items-center gap-1">
            {label}
            {tip && <InfoTip text={tip} />}
          </p>
          <p className="kpi-value mt-1.5">{value}</p>
        </div>
        {spark && <Sparkline values={spark} width={hero ? 120 : 76} height={hero ? 40 : 28} color={accent} />}
      </div>
      {sub && <p className="kpi-sub mt-1">{sub}</p>}
      {delta && (
        <p className="mt-2">
          <span className="delta-chip" data-tone={delta.tone}>
            {delta.text.startsWith("+") ? (
              <ArrowUp size={11} weight="bold" aria-hidden="true" />
            ) : delta.text.startsWith("-") ? (
              <ArrowDown size={11} weight="bold" aria-hidden="true" />
            ) : (
              <Minus size={11} weight="bold" aria-hidden="true" />
            )}
            {delta.text}
            <span className="sr-only"> compared with the previous period{previous ? `, which was ${previous}` : ""}</span>
          </span>
        </p>
      )}
    </li>
  );
}

const sum = (daily: DailyPoint[], k: keyof DailyPoint) => daily.map((d) => Number(d[k]) || 0);
const ratioSeries = (daily: DailyPoint[], top: (d: DailyPoint) => number, bottom: (d: DailyPoint) => number, scale = 1) =>
  daily.map((d) => (bottom(d) > 0 ? (top(d) / bottom(d)) * scale : 0));

// The headline board. Hero row, then pairs, then a row of three, then supporting numbers.
// Every card shows only when its metric has data; context lines come from the report.
export function KpiBoard({ report, caption }: { report: ReportResponse; caption: string }) {
  const t = report.totals;
  const p = report.previous;
  const c = report.currency;
  const days = Math.max(1, report.dateRange.days);
  const daily = report.daily;
  const prevMoney = (v: number | undefined) => (p && v !== undefined ? money(v, c) : null);
  const prevNum = (v: number | undefined) => (p && v !== undefined ? num(v) : null);
  const d = (cur: number, prev: number | undefined, higherIsBetter: boolean | null, rate = false) =>
    p && prev !== undefined ? metricDelta(cur, prev, { higherIsBetter, rate }) : null;

  const hero: KpiCardProps[] = [];
  if (t.spend > 0 || (p?.spend ?? 0) > 0) {
    hero.push({
      family: "spend",
      label: "Money spent",
      tip: "Total ad spend in the selected period, converted to the workspace currency at each day's rate.",
      value: money(t.spend, c),
      sub: `${money(t.spend / days, c)} per day on average over ${days} days`,
      delta: d(t.spend, p?.spend, null),
      previous: prevMoney(p?.spend),
      spark: sum(daily, "spend"),
      hero: true,
    });
  }
  if (t.conversions > 0) {
    hero.push({
      family: "outcome",
      label: "Conversions",
      tip: "Purchases, leads, and sign-ups the ad platforms attribute to the ads in this selection.",
      value: num(t.conversions),
      sub: `${(t.conversions / days).toFixed(1)} per day on average${t.spend > 0 ? ` · ${money(t.cpa, c)} each` : ""}${t.revenue > 0 ? ` · ${money(t.revenue, c)} revenue` : ""}`,
      delta: d(t.conversions, p?.conversions, true),
      previous: prevNum(p?.conversions),
      spark: sum(daily, "conversions"),
      hero: true,
    });
  } else if (t.clicks > 0) {
    hero.push({
      family: "outcome",
      label: "Clicks",
      tip: "No conversions are reported for this selection, so clicks are the main result shown.",
      value: num(t.clicks),
      sub: `${num(t.clicks / days)} per day on average · no conversions reported`,
      delta: d(t.clicks, p?.clicks, true),
      previous: prevNum(p?.clicks),
      spark: sum(daily, "clicks"),
      hero: true,
    });
  }

  const pairs: KpiCardProps[] = [];
  const best = report.highlights.cheapestCpaDay;
  if (t.conversions > 0 && t.spend > 0) {
    if (best) {
      pairs.push({
        family: "efficiency",
        label: "Best day cost per conversion",
        tip: "The cheapest single day in the range. Only days with at least 3 conversions count.",
        value: money(best.cpa, c),
        sub: `${longDate(best.date)} (${num(best.conversions)} conversions)`,
      });
    }
    pairs.push({
      family: "efficiency",
      label: "Average cost per conversion",
      tip: "Money spent divided by conversions across the whole range.",
      value: money(t.cpa, c),
      sub: `${money(t.spend, c)} ÷ ${num(t.conversions)} conversions${report.targets.cpa ? ` · target ${money(report.targets.cpa, c)}` : ""}`,
      delta: p && p.conversions > 0 ? d(t.cpa, p.cpa, false) : null,
      previous: p && p.conversions > 0 ? money(p.cpa, c) : null,
      spark: ratioSeries(daily, (x) => x.spend, (x) => x.conversions),
    });
  }
  if (t.revenue > 0 && t.spend > 0) {
    pairs.push({
      family: "efficiency",
      label: "Return on ad spend",
      tip: "Revenue the platforms attribute to the ads, divided by money spent.",
      value: `${t.roas.toFixed(2)}x`,
      sub: `${money(t.revenue, c)} ÷ ${money(t.spend, c)} spent${report.targets.roas ? ` · target ${report.targets.roas.toFixed(2)}x` : ""}`,
      delta: p && p.spend > 0 ? d(t.roas, p.roas, true) : null,
      previous: p && p.spend > 0 ? `${p.roas.toFixed(2)}x` : null,
      spark: ratioSeries(daily, (x) => x.revenue, (x) => x.spend),
    });
  }
  const b = report.budget;
  if (b.monthlyTarget && b.monthlyTarget > 0) {
    const used = (b.monthSpend / b.monthlyTarget) * 100;
    const elapsed = (b.daysElapsed / Math.max(1, b.daysInMonth)) * 100;
    pairs.push({
      family: "spend",
      label: "Budget used this month",
      tip: "Spend in the calendar month of the end date, against the monthly budget in Settings. The comparison is how far through the month you are.",
      value: `${used.toFixed(1)}%`,
      sub: `${money(b.monthSpend, c)} of ${money(b.monthlyTarget, c)} · day ${b.daysElapsed} of ${b.daysInMonth}`,
      // Spending ahead of the calendar is flagged; behind is neutral.
      delta: { text: `${used - elapsed >= 0 ? "+" : ""}${(used - elapsed).toFixed(1)}pp vs month elapsed`, tone: used - elapsed > 5 ? "bad" : "flat" },
    });
  }

  const reach: KpiCardProps[] = [];
  if (t.impressions > 0) {
    reach.push({
      family: "reach",
      label: "Impressions",
      tip: "How many times ads or posts were shown. One person can see an ad several times.",
      value: num(t.impressions),
      sub: `${days} days · ${num(t.impressions / days)} per day on average`,
      delta: d(t.impressions, p?.impressions, true),
      previous: prevNum(p?.impressions),
      spark: sum(daily, "impressions"),
    });
  }
  if (t.reach > 0) {
    reach.push({
      family: "reach",
      label: "Reach (approx.)",
      tip: "People who saw the ads. Platforms report reach per day and per ad, so the sum is an upper bound on unique people.",
      value: num(t.reach),
      sub: `${num(t.reach / days)} per day on average, added up`,
      delta: d(t.reach, p?.reach, true),
      previous: prevNum(p?.reach),
      spark: sum(daily, "reach"),
    });
  }
  if (t.reach > 0 && t.impressions > 0) {
    reach.push({
      family: "reach",
      label: "Frequency",
      tip: "Impressions divided by reach: how many times the average person saw an ad.",
      value: t.frequency.toFixed(2),
      sub: "impressions per person reached",
      delta: p && p.reach > 0 ? d(t.frequency, p.frequency, null) : null,
      previous: p && p.reach > 0 ? p.frequency.toFixed(2) : null,
    });
  }

  const support: KpiCardProps[] = [];
  if (t.clicks > 0 && hero[1]?.label !== "Clicks") {
    support.push({
      family: "outcome",
      label: "Clicks",
      tip: "All clicks on ads, including profile and reaction clicks.",
      value: num(t.clicks),
      sub: t.spend > 0 ? `${money(t.cpc, c)} per click` : `${num(t.clicks / days)} per day on average`,
      delta: d(t.clicks, p?.clicks, true),
      previous: prevNum(p?.clicks),
      spark: sum(daily, "clicks"),
    });
  }
  if (t.impressions > 0 && t.clicks > 0) {
    support.push({
      family: "efficiency",
      label: "Click rate (CTR)",
      tip: "Clicks divided by impressions. Changes are shown in percentage points.",
      value: `${t.ctr.toFixed(2)}%`,
      sub: `${num(t.clicks)} of ${num(t.impressions)} impressions`,
      delta: p && p.impressions > 0 ? d(t.ctr, p.ctr, true, true) : null,
      previous: p && p.impressions > 0 ? `${p.ctr.toFixed(2)}%` : null,
      spark: ratioSeries(daily, (x) => x.clicks, (x) => x.impressions, 100),
    });
  }
  if (t.landingPageViews > 0) {
    support.push({
      family: "outcome",
      label: "Landing page views",
      tip: "Visits where the landing page finished loading after a click.",
      value: num(t.landingPageViews),
      sub: t.linkClicks > 0 ? `${t.landingPageViewRate.toFixed(1)}% of ${num(t.linkClicks)} link clicks` : `${num(t.landingPageViews / days)} per day on average`,
      delta: d(t.landingPageViews, p?.landingPageViews, true),
      previous: prevNum(p?.landingPageViews),
      spark: sum(daily, "landingPageViews"),
    });
  }
  if (report.web.hasData && t.sessions > 0) {
    support.push({
      family: "web",
      label: "Website sessions",
      tip: "Visits to the website recorded by GA4, from every source, not only ads.",
      value: num(t.sessions),
      sub: `${num(t.sessions / days)} per day on average`,
      delta: d(t.sessions, p?.sessions, true),
      previous: prevNum(p?.sessions),
      spark: sum(daily, "sessions"),
    });
  }

  const grid = (n: number) =>
    n >= 4 ? "grid-cols-2 lg:grid-cols-4" : n === 3 ? "grid-cols-1 sm:grid-cols-3" : n === 2 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1";
  const rows: Array<{ key: string; cards: KpiCardProps[] }> = [
    { key: "hero", cards: hero },
    { key: "pairs", cards: pairs },
    { key: "reach", cards: reach },
    { key: "support", cards: support },
  ].filter((r) => r.cards.length > 0);

  return (
    <section aria-label="Key metrics" className="report-section space-y-3">
      <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
        {caption}
      </p>
      {rows.map((r) => (
        <ul key={r.key} className={`grid gap-3 ${grid(r.cards.length)}`}>
          {r.cards.map((card) => (
            <KpiCard key={card.label} {...card} />
          ))}
        </ul>
      ))}
    </section>
  );
}

