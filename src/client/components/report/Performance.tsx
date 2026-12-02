import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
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

type TrendMetric = "spend" | "clicks" | "conversions" | "cpa" | "roas" | "sessions";

export function TrendChart({ report }: { report: ReportResponse }) {
  const [gran, setGran] = useState<Granularity>(report.dateRange.days > 120 ? "month" : report.dateRange.days > 45 ? "week" : "day");
  const [metric, setMetric] = useState<TrendMetric>("spend");
  const metricOptions: Array<{ id: TrendMetric; label: string }> = [
    { id: "spend", label: "Spend" },
    { id: "clicks", label: "Clicks" },
    { id: "conversions", label: "Conversions" },
    { id: "cpa", label: "Cost per conversion" },
    ...(report.totals.revenue > 0 ? [{ id: "roas" as const, label: "ROAS" }] : []),
    ...(report.web.hasData ? [{ id: "sessions" as const, label: "Sessions" }] : []),
  ];

  const data = useMemo(() => {
    const cur = aggregateDaily(report.daily, gran);
    const prev = report.previousDaily ? aggregateDaily(report.previousDaily, gran) : [];
    // Previous buckets align by position: bucket i of the prior window sits under bucket i now.
    const offset = Math.max(0, prev.length - cur.length);
    return cur.map((b, i) => {
      const p = prev[i + offset];
      return {
        label: bucketLabel(b.key, gran),
        current: Number((b.totals[metric] as number).toFixed(2)),
        previous: p ? Number((p.totals[metric] as number).toFixed(2)) : undefined,
      };
    });
  }, [report.daily, report.previousDaily, gran, metric]);

  const def = METRICS[metric]!;
  const isMoney = metric === "spend" || metric === "cpa";
  const fmt = (v: number) => (isMoney ? money(v, report.currency) : metric === "roas" ? `${v.toFixed(2)}x` : num(v));
  const hasAny = data.some((d) => d.current > 0);

  return (
    <Section
      title="Performance trend"
      caption={
        report.previousDaily
          ? "The faint line is the previous period, lined up bucket by bucket."
          : "Turn on the comparison to overlay the previous period."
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
          <select id="trend-metric" value={metric} onChange={(e) => setMetric(e.target.value as TrendMetric)} className="studio-input w-auto py-1 text-xs">
            {metricOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </>
      }
    >
      {hasAny ? (
        <div className="h-64 w-full sm:h-72">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ left: 4, right: 8, top: 8 }}>
              <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" />
              <XAxis dataKey="label" tick={{ fill: "var(--ink-secondary)", fontSize: 11 }} minTickGap={16} />
              <YAxis tick={{ fill: "var(--ink-secondary)", fontSize: 11 }} tickFormatter={(v: number) => (isMoney ? num(v) : num(v))} width={48} />
              <Tooltip content={<StudioChartTooltip currency={report.currency} valueFormatter={(v) => fmt(v)} />} />
              {report.previousDaily && (
                <Line isAnimationActive={false} type="monotone" dataKey="previous" name="Previous period" stroke="var(--chart-5)" strokeOpacity={0.55} strokeDasharray="4 3" dot={false} strokeWidth={1.5} />
              )}
              <Line isAnimationActive={false} type="monotone" dataKey="current" name={def.label} stroke="var(--chart-1)" dot={gran !== "day"} strokeWidth={2} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <EmptyNote>No {def.label.toLowerCase()} recorded in this range for the current selection.</EmptyNote>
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
