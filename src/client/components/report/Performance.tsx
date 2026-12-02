import { useMemo, useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { MetricTotals, ReportResponse } from "../../../core/report-types.ts";
import { StudioChartTooltip } from "../StudioTooltip.tsx";
import {
  aggregateDaily,
  bucketLabel,
  channelLabel,
  deltaPct,
  deltaTone,
  formatDelta,
  type Granularity,
  money,
  num,
  toneColor,
} from "./format.ts";
import { METRICS } from "./metrics.ts";
import { EmptyNote, Section, SegTabs } from "./ui.tsx";

type TrendMetric = "combo" | "spend" | "clicks" | "conversions" | "cpa" | "roas" | "sessions";
type SeriesKey = "bars" | "current" | "rolling" | "periodAvg" | "previous";

// Additive metrics can be summed into a running total; ratios cannot.
const ADDITIVE = new Set<TrendMetric>(["combo", "spend", "clicks", "conversions", "sessions"]);

// Ratios with a zero denominator are undefined (a gap in the line), not zero.
function valueOf(t: MetricTotals, metric: Exclude<TrendMetric, "combo">): number | undefined {
  if (metric === "cpa") return t.conversions > 0 ? t.spend / t.conversions : undefined;
  if (metric === "roas") return t.spend > 0 ? t.revenue / t.spend : undefined;
  return t[metric];
}

// Trailing 7-day value. Ratios use 7-day sums (spend over conversions), not an average of
// daily ratios, so a quiet day does not swing the line.
function rolling7(points: MetricTotals[], i: number, metric: Exclude<TrendMetric, "combo">): number | undefined {
  if (i < 6) return undefined;
  const win = points.slice(i - 6, i + 1);
  const s = (k: keyof MetricTotals) => win.reduce((acc, p) => acc + p[k], 0);
  if (metric === "cpa") return s("conversions") > 0 ? s("spend") / s("conversions") : undefined;
  if (metric === "roas") return s("spend") > 0 ? s("revenue") / s("spend") : undefined;
  return s(metric) / 7;
}

export function TrendChart({ report }: { report: ReportResponse }) {
  const [gran, setGran] = useState<Granularity>(report.dateRange.days > 120 ? "month" : report.dateRange.days > 45 ? "week" : "day");
  const canCombo = report.totals.conversions > 0 && report.totals.spend > 0;
  const [metric, setMetric] = useState<TrendMetric>(canCombo ? "combo" : "spend");
  const [cumulative, setCumulative] = useState(false);
  const [hidden, setHidden] = useState<Set<SeriesKey>>(new Set());
  const metricOptions: Array<{ id: TrendMetric; label: string }> = [
    ...(canCombo ? [{ id: "combo" as const, label: "Conversions and cost per conversion" }] : []),
    { id: "spend", label: "Spend" },
    { id: "clicks", label: "Clicks" },
    { id: "conversions", label: "Conversions" },
    { id: "cpa", label: "Cost per conversion" },
    ...(report.totals.revenue > 0 ? [{ id: "roas" as const, label: "ROAS" }] : []),
    ...(report.web.hasData ? [{ id: "sessions" as const, label: "Sessions" }] : []),
  ];
  const active = metricOptions.some((o) => o.id === metric) ? metric : metricOptions[0]!.id;
  const cum = cumulative && ADDITIVE.has(active);
  const lineMetric: Exclude<TrendMetric, "combo"> = active === "combo" ? "cpa" : active;
  const c = report.currency;

  const data = useMemo(() => {
    const cur = aggregateDaily(report.daily, gran);
    const prev = report.previousDaily ? aggregateDaily(report.previousDaily, gran) : [];
    const offset = Math.max(0, prev.length - cur.length);
    const totals = cur.map((b) => b.totals);
    // Running sums for the cumulative view; the combo line becomes running cost per conversion.
    let runSpend = 0;
    let runConv = 0;
    let runVal = 0;
    let runPrev = 0;
    const rows = cur.map((b, i) => {
      const p = prev[i + offset];
      runSpend += b.totals.spend;
      runConv += b.totals.conversions;
      const v = valueOf(b.totals, lineMetric);
      runVal += active === "combo" ? 0 : (v ?? 0);
      if (p) runPrev += active === "combo" ? p.totals.conversions : (valueOf(p.totals, lineMetric) ?? 0);
      const lineValue = cum ? (active === "combo" ? (runConv > 0 ? runSpend / runConv : undefined) : runVal) : v;
      const prevValue = p ? (cum ? runPrev : active === "combo" ? p.totals.conversions : valueOf(p.totals, lineMetric)) : undefined;
      const round = (x: number | undefined) => (x === undefined ? undefined : Number(x.toFixed(2)));
      return {
        label: bucketLabel(b.key, gran),
        bars: active === "combo" ? (cum ? runConv : b.totals.conversions) : undefined,
        current: round(lineValue),
        rolling: !cum && gran === "day" ? round(rolling7(totals, i, lineMetric)) : undefined,
        previous: round(prevValue),
      };
    });
    return rows;
  }, [report.daily, report.previousDaily, gran, active, lineMetric, cum]);

  // Period average of the bucketed values (ratios: the range total, not a mean of ratios).
  const periodAvg = useMemo(() => {
    if (cum || data.length === 0) return undefined;
    const t = report.totals;
    if (lineMetric === "cpa") return t.conversions > 0 ? t.spend / t.conversions : undefined;
    if (lineMetric === "roas") return t.spend > 0 ? t.revenue / t.spend : undefined;
    return data.reduce((s, d) => s + (d.current ?? 0), 0) / data.length;
  }, [data, cum, lineMetric, report.totals]);

  const isMoney = lineMetric === "spend" || lineMetric === "cpa";
  const fmtLine = (v: number) => (isMoney ? money(v, c) : lineMetric === "roas" ? `${v.toFixed(2)}x` : num(v));
  const lineLabel = active === "combo" ? (cum ? "Running cost per conversion" : "Cost per conversion") : METRICS[lineMetric]!.label;
  const hasAny = data.some((d) => (d.current ?? 0) > 0 || (d.bars ?? 0) > 0);
  const gName = gran === "day" ? "Daily" : gran === "week" ? "Weekly" : "Monthly";

  const legend: Array<{ key: SeriesKey; label: string; color: string; dashed?: boolean; show: boolean }> = [
    { key: "bars", label: cum ? "Conversions, running total" : "Conversions", color: "var(--fam-outcome)", show: active === "combo" },
    { key: "current", label: cum && active !== "combo" ? `${lineLabel}, running total` : lineLabel, color: active === "combo" ? "var(--fam-spend)" : "var(--chart-1)", show: true },
    { key: "rolling", label: `${lineLabel}, 7-day average`, color: "var(--fam-web)", show: !cum && gran === "day" },
    { key: "periodAvg", label: "Period average", color: "var(--ink-secondary)", dashed: true, show: periodAvg !== undefined },
    { key: "previous", label: "Previous period", color: "var(--chart-5)", dashed: true, show: Boolean(report.previousDaily) },
  ];
  const visible = (k: SeriesKey) => !hidden.has(k) && legend.find((l) => l.key === k)?.show;
  const toggle = (k: SeriesKey) =>
    setHidden((h) => {
      const next = new Set(h);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  return (
    <Section
      title="Performance trend"
      caption={
        active === "combo"
          ? `${gName} conversions as bars, with what each one cost as the line. Select a legend item to hide or show it.`
          : "Select a legend item to hide or show it. The previous period lines up bucket by bucket."
      }
      actions={
        <>
          <SegTabs
            label="Granularity"
            value={gran}
            onChange={setGran}
            options={[
              { id: "day", label: "Daily" },
              { id: "week", label: "Weekly" },
              { id: "month", label: "Monthly" },
            ]}
          />
          <label className="sr-only" htmlFor="trend-metric">
            Metric
          </label>
          <select id="trend-metric" value={active} onChange={(e) => setMetric(e.target.value as TrendMetric)} className="studio-input w-auto py-1 text-xs">
            {metricOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
          <label className="inline-flex min-h-[44px] items-center gap-2 text-xs font-semibold" title={ADDITIVE.has(active) ? undefined : "Ratios cannot be added up over time"}>
            <input type="checkbox" checked={cum} disabled={!ADDITIVE.has(active)} onChange={(e) => setCumulative(e.target.checked)} />
            Cumulative
          </label>
        </>
      }
    >
      {hasAny ? (
        <>
          <ul className="no-print mb-2 flex flex-wrap gap-1.5" aria-label="Chart series">
            {legend
              .filter((l) => l.show)
              .map((l) => {
                const on = !hidden.has(l.key);
                return (
                  <li key={l.key}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggle(l.key)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-2 text-xs font-semibold"
                      style={{ color: on ? "var(--ink-primary)" : "var(--ink-secondary)", opacity: on ? 1 : 0.6, border: "1px solid var(--border-subtle)" }}
                    >
                      <span
                        aria-hidden="true"
                        className="inline-block h-0 w-4"
                        style={{ borderTop: `${l.key === "bars" ? 8 : 2}px ${l.dashed ? "dashed" : "solid"} ${l.color}` }}
                      />
                      {l.label}
                    </button>
                  </li>
                );
              })}
          </ul>
          <div className="h-64 w-full sm:h-80">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={data} margin={{ left: 4, right: 8, top: 8 }}>
                <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={{ fill: "var(--ink-secondary)", fontSize: 11 }} minTickGap={16} />
                {active === "combo" && (
                  <YAxis yAxisId="bars" tick={{ fill: "var(--ink-secondary)", fontSize: 11 }} tickFormatter={(v: number) => num(v)} width={40} />
                )}
                <YAxis
                  yAxisId="line"
                  orientation={active === "combo" ? "right" : "left"}
                  tick={{ fill: "var(--ink-secondary)", fontSize: 11 }}
                  tickFormatter={(v: number) => num(v)}
                  width={52}
                />
                <Tooltip
                  content={
                    <StudioChartTooltip
                      currency={c}
                      valueFormatter={(v, name) => (name.startsWith("Conversions") ? num(v) : fmtLine(v))}
                    />
                  }
                />
                {visible("bars") && (
                  <Bar isAnimationActive={false} yAxisId="bars" dataKey="bars" name={legend[0]!.label} fill="var(--fam-outcome)" fillOpacity={0.55} stroke="var(--fam-outcome)" radius={[2, 2, 0, 0]} />
                )}
                {visible("previous") && (
                  <Line isAnimationActive={false} yAxisId={active === "combo" ? "bars" : "line"} type="monotone" dataKey="previous" name={active === "combo" ? "Conversions, previous period" : "Previous period"} stroke="var(--chart-5)" strokeOpacity={0.6} strokeDasharray="4 3" dot={false} strokeWidth={1.5} />
                )}
                {visible("current") && (
                  <Line isAnimationActive={false} yAxisId="line" type="monotone" dataKey="current" name={legend[1]!.label} stroke={legend[1]!.color} dot={gran !== "day" || lineMetric === "cpa" || lineMetric === "roas" ? { r: 2.5 } : false} strokeWidth={2} />
                )}
                {visible("rolling") && (
                  <Line isAnimationActive={false} yAxisId="line" type="monotone" dataKey="rolling" name={`${lineLabel}, 7-day average`} stroke="var(--fam-web)" dot={false} strokeWidth={1.75} connectNulls />
                )}
                {visible("periodAvg") && periodAvg !== undefined && (
                  <ReferenceLine yAxisId="line" y={periodAvg} stroke="var(--ink-secondary)" strokeDasharray="6 4" ifOverflow="extendDomain" label={{ value: `Avg ${fmtLine(periodAvg)}`, position: "insideTopLeft", fill: "var(--ink-secondary)", fontSize: 11 }} />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </>
      ) : (
        <EmptyNote>No {lineLabel.toLowerCase()} recorded in this range for the current selection.</EmptyNote>
      )}
    </Section>
  );
}

const FUNNEL_STEPS: Array<{ key: keyof MetricTotals; label: string }> = [
  { key: "impressions", label: "Impressions" },
  { key: "linkClicks", label: "Link clicks" },
  { key: "landingPageViews", label: "Landing page views" },
  { key: "addToCart", label: "Added to cart" },
  { key: "checkouts", label: "Started checkout" },
  { key: "purchases", label: "Purchases" },
];

export function FunnelCard({ report }: { report: ReportResponse }) {
  const t = report.totals;
  const steps = FUNNEL_STEPS.filter((s) => t[s.key] > 0);
  const extras = (["leads", "registrations"] as const).filter((k) => t[k] > 0);
  if (steps.length < 2 && extras.length === 0) return null;
  const top = steps[0] ? t[steps[0].key] : 0;
  const reporters = (k: keyof MetricTotals) =>
    report.byChannel.filter((c) => c.metrics[k] > 0).map((c) => channelLabel(c.channel));
  const missing = FUNNEL_STEPS.filter((s) => t[s.key] === 0).map((s) => s.label.toLowerCase());

  return (
    <Section
      title="Funnel"
      caption="Each step shows how many people moved on from the step before it, and what each one cost."
    >
      <ol className="space-y-2">
        {steps.map((s, i) => {
          const v = t[s.key];
          const prevStep = i > 0 ? t[steps[i - 1]!.key] : null;
          const stepRate = prevStep ? (v / prevStep) * 100 : null;
          const width = top > 0 ? Math.max(2, Math.sqrt(v / top) * 100) : 0;
          const prevV = report.previous ? report.previous[s.key] : null;
          const d = deltaPct(v, prevV);
          return (
            <li key={s.key}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                <span className="font-semibold">{s.label}</span>
                <span className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                  {stepRate !== null && `${stepRate.toFixed(stepRate < 1 ? 2 : 1)}% of previous step · `}
                  {i > 0 && t.spend > 0 && `${money(t.spend / v, report.currency)} each · `}
                  <span style={{ color: toneColor(deltaTone(d, true)) }}>{d !== null ? formatDelta(d) : ""}</span>
                </span>
              </div>
              <div className="mt-1 flex items-center gap-2">
                <div className="h-6 flex-1 rounded" style={{ backgroundColor: "var(--bg-sunken)" }}>
                  <div className="h-full rounded" style={{ width: `${width}%`, backgroundColor: i === steps.length - 1 ? "var(--chart-2)" : "var(--chart-1)" }} />
                </div>
                <span className="font-mono-num w-20 shrink-0 text-right text-sm font-semibold">{num(v)}</span>
              </div>
              <p className="sr-only">Reported by {reporters(s.key).join(", ")}</p>
            </li>
          );
        })}
      </ol>
      {extras.length > 0 && (
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {extras.map((k) => (
            <div key={k} className="studio-sunken p-2.5">
              <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                {k === "leads" ? "Leads" : "Sign-ups"}
              </p>
              <p className="font-mono-num text-base font-semibold">{num(t[k])}</p>
              {t.spend > 0 && (
                <p className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                  {money(t.spend / t[k], report.currency)} each
                </p>
              )}
            </div>
          ))}
        </div>
      )}
      <p className="mt-3 text-xs" style={{ color: "var(--ink-secondary)" }}>
        Bar widths use a square-root scale so small steps stay visible. Steps come from{" "}
        {[...new Set(steps.flatMap((s) => reporters(s.key)))].join(", ") || "the connected platforms"}
        {missing.length > 0 && `; ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not reported for this selection and hidden`}.
      </p>
    </Section>
  );
}

export function ChannelCards({
  report,
  activeChannels,
  onToggle,
}: {
  report: ReportResponse;
  activeChannels: string[];
  onToggle: (channel: string) => void;
}) {
  if (report.byChannel.length === 0) return null;
  const c = report.currency;
  return (
    <Section
      title="Channels"
      caption={
        activeChannels.length > 0
          ? "Filtered to the highlighted channels. Select a card again to remove it from the filter."
          : "Select a channel to filter the whole page to it."
      }
    >
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {report.byChannel
          .slice()
          .sort((a, b) => b.metrics.spend - a.metrics.spend || b.metrics.impressions - a.metrics.impressions)
          .map((ch) => {
            const active = activeChannels.includes(ch.channel);
            const d = deltaPct(ch.metrics.spend, ch.previous?.spend);
            const cpaD = ch.metrics.conversions > 0 && (ch.previous?.conversions ?? 0) > 0 ? deltaPct(ch.metrics.cpa, ch.previous!.cpa) : null;
            const isWeb = ch.metrics.spend === 0 && ch.metrics.sessions > 0;
            return (
              <li key={ch.channel}>
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => onToggle(ch.channel)}
                  className="w-full rounded-lg border p-3.5 text-left"
                  style={{
                    borderColor: active ? "var(--brand-teal)" : "var(--border-subtle)",
                    backgroundColor: active ? "var(--brand-teal-tint)" : "var(--bg-sunken)",
                  }}
                >
                  <p className="text-sm font-semibold">{channelLabel(ch.channel)}</p>
                  <p className="mt-1 font-mono-num text-lg font-medium">
                    {isWeb ? `${num(ch.metrics.sessions)} sessions` : money(ch.metrics.spend, c)}
                  </p>
                  <dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono-num text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    <div>
                      <dt>Conv.</dt>
                      <dd style={{ color: "var(--ink-primary)" }}>{num(ch.metrics.conversions)}</dd>
                    </div>
                    <div>
                      <dt>CPA</dt>
                      <dd style={{ color: "var(--ink-primary)" }}>{ch.metrics.conversions > 0 ? money(ch.metrics.cpa, c) : "n/a"}</dd>
                    </div>
                    <div>
                      <dt>CTR</dt>
                      <dd style={{ color: "var(--ink-primary)" }}>{ch.metrics.impressions > 0 ? `${ch.metrics.ctr.toFixed(2)}%` : "n/a"}</dd>
                    </div>
                  </dl>
                  {(d !== null || cpaD !== null) && (
                    <p className="mt-1.5 font-mono-num text-[11px]">
                      {d !== null && <span style={{ color: "var(--ink-secondary)" }}>Spend {formatDelta(d)}</span>}
                      {cpaD !== null && (
                        <span style={{ color: toneColor(deltaTone(cpaD, false)) }}>
                          {d !== null ? " · " : ""}CPA {formatDelta(cpaD)}
                        </span>
                      )}
                    </p>
                  )}
                </button>
              </li>
            );
          })}
      </ul>
    </Section>
  );
}
