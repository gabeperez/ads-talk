import { CaretDown, CaretUp, DownloadSimple } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { BreakdownRow, DailyPoint, MetricTotals, ReportResponse } from "../../../core/report-types.ts";
import { StudioChartTooltip } from "../StudioTooltip.tsx";
import { channelLabel, derive, downloadCsv, longDate, money, num } from "./format.ts";
import { EmptyNote, Section, SegTabs, StatTile } from "./ui.tsx";

type BreakdownTab = "geo" | "ageGender" | "placement";

export function Breakdowns({ report, campaignsFiltered }: { report: ReportResponse; campaignsFiltered: boolean }) {
  const available = (["geo", "ageGender", "placement"] as const).filter((k) => report.breakdowns[k].length > 0);
  const [tab, setTab] = useState<BreakdownTab>(available[0] ?? "geo");
  if (available.length === 0) return null;
  const active = available.includes(tab) ? tab : available[0]!;
  const rows = report.breakdowns[active];
  const totalSpend = rows.reduce((s, r) => s + r.spend, 0);
  const labels: Record<BreakdownTab, string> = { geo: "Country", ageGender: "Age and gender", placement: "Placement" };
  const top = rows.slice(0, 12);
  const c = report.currency;

  return (
    <Section
      title="Audience"
      caption={
        campaignsFiltered
          ? "Platforms report these splits for the whole ad account, so they cover the selected accounts, not only the selected campaigns."
          : "Where the money went and who responded, as reported by the ad platforms."
      }
      actions={
        <SegTabs
          label="Breakdown"
          value={active}
          onChange={setTab}
          options={available.map((k) => ({ id: k, label: labels[k] }))}
        />
      }
    >
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="h-72">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={top.map((r) => ({ label: r.value, spend: Number(r.spend.toFixed(2)) }))} layout="vertical" margin={{ left: 8, right: 8 }}>
              <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" horizontal={false} />
              <XAxis type="number" tick={{ fill: "var(--ink-secondary)", fontSize: 11 }} tickFormatter={(v: number) => num(v)} />
              <YAxis type="category" dataKey="label" width={110} tick={{ fill: "var(--ink-secondary)", fontSize: 11 }} />
              <Tooltip content={<StudioChartTooltip currency={c} />} />
              <Bar isAnimationActive={false} dataKey="spend" name="Spend" fill="var(--chart-1)" radius={[0, 3, 3, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <BreakdownTable rows={rows} label={labels[active]} currency={c} totalSpend={totalSpend} />
      </div>
    </Section>
  );
}

function BreakdownTable({ rows, label, currency, totalSpend }: { rows: BreakdownRow[]; label: string; currency: string; totalSpend: number }) {
  return (
    <div className="max-h-72 overflow-auto">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0" style={{ backgroundColor: "var(--bg-surface)", color: "var(--ink-secondary)" }}>
          <tr>
            <th className="py-1.5 pr-2 font-semibold">{label}</th>
            <th className="px-2 py-1.5 text-right font-semibold">Spend</th>
            <th className="px-2 py-1.5 text-right font-semibold">Share</th>
            <th className="px-2 py-1.5 text-right font-semibold">CTR</th>
            <th className="px-2 py-1.5 text-right font-semibold">Conv.</th>
            <th className="py-1.5 pl-2 text-right font-semibold">CPA</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.value} className="border-t" style={{ borderColor: "var(--border-subtle)" }}>
              <td className="py-1.5 pr-2 font-semibold">{r.value}</td>
              <td className="px-2 py-1.5 text-right font-mono-num">{money(r.spend, currency)}</td>
              <td className="px-2 py-1.5 text-right font-mono-num">{totalSpend > 0 ? `${((r.spend / totalSpend) * 100).toFixed(1)}%` : "n/a"}</td>
              <td className="px-2 py-1.5 text-right font-mono-num">{r.impressions > 0 ? `${r.ctr.toFixed(2)}%` : "n/a"}</td>
              <td className="px-2 py-1.5 text-right font-mono-num">{num(r.conversions)}</td>
              <td className="py-1.5 pl-2 text-right font-mono-num">{r.conversions > 0 ? money(r.cpa, currency) : "n/a"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function WhenItSells({ report }: { report: ReportResponse }) {
  const c = report.currency;
  const hasConv = report.totals.conversions > 0;
  const rows = report.dayOfWeek
    .slice()
    .sort((a, b) => ((a.dow + 6) % 7) - ((b.dow + 6) % 7)) // Monday first
    .map((d) => ({
      label: DOW[d.dow] ?? String(d.dow),
      spend: d.days > 0 ? Number((d.spend / d.days).toFixed(2)) : 0,
      conversions: d.days > 0 ? Number((d.conversions / d.days).toFixed(2)) : 0,
    }));
  if (report.totals.spend === 0 && !hasConv) return null;
  const h = report.highlights;
  const bestDow = hasConv ? rows.reduce((best, r) => (r.conversions > best.conversions ? r : best), rows[0]!) : null;

  return (
    <Section
      title="When it converts"
      caption="Average spend and conversions for each weekday in the range, plus the standout days."
    >
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="h-60 lg:col-span-2">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows}>
              <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: "var(--ink-secondary)", fontSize: 11 }} />
              <YAxis yAxisId="s" tick={{ fill: "var(--ink-secondary)", fontSize: 11 }} tickFormatter={(v: number) => num(v)} width={44} />
              {hasConv && <YAxis yAxisId="c" orientation="right" tick={{ fill: "var(--ink-secondary)", fontSize: 11 }} width={32} />}
              <Tooltip
                content={
                  <StudioChartTooltip
                    currency={c}
                    valueFormatter={(v, name) => (name.startsWith("Avg spend") ? money(v, c) : v.toFixed(1))}
                  />
                }
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar isAnimationActive={false} yAxisId="s" dataKey="spend" name="Avg spend per day" fill="var(--chart-1)" radius={[3, 3, 0, 0]} />
              {hasConv && <Bar isAnimationActive={false} yAxisId="c" dataKey="conversions" name="Avg conversions per day" fill="var(--chart-2)" radius={[3, 3, 0, 0]} />}
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
          {h.peakConversionDay && (
            <StatTile label="Most conversions in a day" value={num(h.peakConversionDay.conversions)} sub={longDate(h.peakConversionDay.date)} />
          )}
          {h.cheapestCpaDay && (
            <StatTile
              label="Cheapest day per conversion"
              value={money(h.cheapestCpaDay.cpa, c)}
              sub={`${longDate(h.cheapestCpaDay.date)}, ${num(h.cheapestCpaDay.conversions)} conversions`}
              tip="Only days with at least 3 conversions count, so a single lucky conversion does not win."
            />
          )}
          {h.peakSpendDay && <StatTile label="Biggest spend day" value={money(h.peakSpendDay.spend, c)} sub={longDate(h.peakSpendDay.date)} />}
          {bestDow && bestDow.conversions > 0 && (
            <StatTile label="Best weekday on average" value={bestDow.label} sub={`${bestDow.conversions.toFixed(1)} conversions per ${bestDow.label}`} />
          )}
        </div>
      </div>
    </Section>
  );
}

export function WebSection({ report }: { report: ReportResponse }) {
  if (!report.web.hasData) return null;
  const w = report.web;
  const c = report.currency;
  return (
    <Section title="Website (GA4)" caption="All website traffic from GA4, by the channel group GA4 assigns. Includes visits that did not come from ads.">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <StatTile label="Sessions" value={num(w.totals.sessions)} />
        <StatTile label="Key events" value={num(w.totals.conversions)} tip="GA4 key events (conversions) in the range." />
        {w.totals.revenue > 0 && <StatTile label="Revenue" value={money(w.totals.revenue, c)} />}
      </div>
      <ul className="mt-4 space-y-2">
        {w.byChannelGroup.map((g) => {
          // Computed here so the share is always a percent of the sessions shown.
          const share = w.totals.sessions > 0 ? (g.sessions / w.totals.sessions) * 100 : 0;
          return (
          <li key={g.group}>
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <span className="font-semibold">{g.group}</span>
              <span className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                {num(g.sessions)} sessions · {share.toFixed(1)}% · {num(g.conversions)} key events
              </span>
            </div>
            <div className="mt-1 h-2 rounded-full" style={{ backgroundColor: "var(--bg-sunken)" }}>
              <div className="h-full rounded-full" style={{ width: `${Math.min(100, share)}%`, backgroundColor: "var(--chart-1)" }} />
            </div>
          </li>
          );
        })}
      </ul>
    </Section>
  );
}

const RUN_COLOR = { spend: "var(--fam-spend)", conversions: "var(--fam-outcome)", sessions: "var(--fam-web)", impressions: "var(--fam-reach)" } as const;

type DailyCol = { key: keyof MetricTotals | "cpa" | "ctr"; label: string; money?: boolean };

export function DailyTable({ report }: { report: ReportResponse }) {
  const [asc, setAsc] = useState(false);
  const [sortKey, setSortKey] = useState<DailyCol["key"] | "date">("date");
  const [expanded, setExpanded] = useState(false);
  const t = report.totals;
  const cols: DailyCol[] = (
    [
      { key: "spend", label: "Spend", money: true },
      { key: "impressions", label: "Impr." },
      { key: "reach", label: "Reach" },
      { key: "clicks", label: "Clicks" },
      { key: "ctr", label: "CTR" },
      { key: "linkClicks", label: "Link clicks" },
      { key: "landingPageViews", label: "LP views" },
      { key: "addToCart", label: "Cart" },
      { key: "checkouts", label: "Checkout" },
      { key: "purchases", label: "Purchases" },
      { key: "leads", label: "Leads" },
      { key: "conversions", label: "Conv." },
      { key: "cpa", label: "CPA", money: true },
      { key: "revenue", label: "Revenue", money: true },
      { key: "sessions", label: "Sessions" },
    ] as DailyCol[]
  ).filter((c) => c.key === "cpa" ? t.conversions > 0 : c.key === "ctr" ? t.impressions > 0 : (t[c.key as keyof MetricTotals] ?? 0) > 0);

  const value = (d: DailyPoint, k: DailyCol["key"]): number => {
    if (k === "cpa") return d.conversions > 0 ? d.spend / d.conversions : 0;
    if (k === "ctr") return derive(d).ctr;
    return d[k];
  };
  const rows = useMemo(() => {
    const out = report.daily.filter((d) => d.spend > 0 || d.impressions > 0 || d.sessions > 0 || d.conversions > 0);
    return out.sort((a, b) => {
      const cmp = sortKey === "date" ? a.date.localeCompare(b.date) : value(a, sortKey) - value(b, sortKey);
      return asc ? cmp : -cmp;
    });
  }, [report.daily, sortKey, asc]);
  const visible = expanded ? rows : rows.slice(0, 14);

  // Running total and volume bar follow the main measure for this selection, always in date
  // order, whatever column the table is sorted by.
  const runKey: "spend" | "conversions" | "sessions" | "impressions" =
    t.spend > 0 ? "spend" : t.conversions > 0 ? "conversions" : t.sessions > 0 ? "sessions" : "impressions";
  const runLabel = runKey === "spend" ? "Spend" : runKey === "conversions" ? "Conversions" : runKey === "sessions" ? "Sessions" : "Impressions";
  const running = useMemo(() => {
    const out = new Map<string, { total: number; growth: number | null }>();
    let total = 0;
    for (const d of [...report.daily].sort((a, b) => a.date.localeCompare(b.date))) {
      const before = total;
      total += d[runKey];
      out.set(d.date, { total, growth: before > 0 ? ((total - before) / before) * 100 : null });
    }
    return out;
  }, [report.daily, runKey]);
  const maxDay = Math.max(1, ...report.daily.map((d) => d[runKey]));
  const fmtRun = (v: number) => (runKey === "spend" ? money(v, report.currency) : num(v));
  const fmt = (c: DailyCol, v: number) =>
    c.key === "ctr" ? `${v.toFixed(2)}%` : c.key === "cpa" && v === 0 ? "n/a" : c.money ? money(v, report.currency) : num(v);

  const exportCsv = () =>
    downloadCsv(
      "daily.csv",
      ["Date", ...cols.map((c) => c.label)],
      [...rows].sort((a, b) => a.date.localeCompare(b.date)).map((d) => [d.date, ...cols.map((c) => Number(value(d, c.key).toFixed(4)))]),
    );

  const header = (k: DailyCol["key"] | "date", label: string, left = false) => {
    const active = sortKey === k;
    return (
      <th key={k} scope="col" aria-sort={active ? (asc ? "ascending" : "descending") : "none"} className={`report-th px-2 py-1 ${left ? "text-left sm:pl-5" : "text-right"}`}>
        <button
          type="button"
          className="inline-flex min-h-[36px] items-center gap-0.5"
          onClick={() => {
            if (active) setAsc((v) => !v);
            else {
              setSortKey(k);
              setAsc(false);
            }
          }}
        >
          {label}
          {active && (asc ? <CaretUp size={12} aria-hidden="true" /> : <CaretDown size={12} aria-hidden="true" />)}
        </button>
      </th>
    );
  };

  return (
    <Section
      title="Daily breakdown"
      caption="Every day with activity in the selection. Weekends are highlighted. The running total and growth percent are in date order, whatever the sort. Columns with no data in the range are hidden."
      actions={
        <button type="button" onClick={exportCsv} className="btn-secondary text-xs" disabled={rows.length === 0}>
          <DownloadSimple size={14} aria-hidden="true" />
          CSV
        </button>
      }
    >
      {rows.length === 0 ? (
        <EmptyNote>No daily activity in this range.</EmptyNote>
      ) : (
        <>
          <div className={`-mx-4 overflow-auto sm:-mx-5 ${expanded ? "max-h-[640px]" : ""}`}>
            <table className="w-full min-w-[860px] text-left text-xs">
              <thead>
                <tr>
                  {header("date", "Date", true)}
                  <th scope="col" className="report-th px-2 py-1 text-left">
                    Day
                  </th>
                  {cols.map((c) => header(c.key, c.label))}
                  <th scope="col" className="report-th px-2 py-1 text-right">
                    {runLabel} to date
                  </th>
                  <th scope="col" className="report-th px-2 py-1 text-left sm:pr-5">
                    <span className="sr-only">{runLabel} that day, as a bar</span>
                    <span aria-hidden="true">Volume</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((d) => {
                  const dow = new Date(`${d.date}T00:00:00Z`).getUTCDay();
                  const run = running.get(d.date);
                  const width = Math.max(2, (d[runKey] / maxDay) * 100);
                  return (
                    <tr key={d.date} className="border-t" style={{ borderColor: "var(--border-subtle)" }}>
                      <td className="px-2 py-1.5 font-mono-num whitespace-nowrap sm:pl-5">{d.date}</td>
                      <td className={`px-2 py-1.5 whitespace-nowrap ${dow === 0 || dow === 6 ? "weekend-day" : ""}`}>{DOW[dow]}</td>
                      {cols.map((c) => (
                        <td key={c.key} className="px-2 py-1.5 text-right font-mono-num whitespace-nowrap">
                          {fmt(c, value(d, c.key))}
                        </td>
                      ))}
                      <td className="px-2 py-1.5 text-right font-mono-num whitespace-nowrap">
                        {run ? fmtRun(run.total) : ""}
                        {run?.growth !== null && run?.growth !== undefined && (
                          <span className="ml-1" style={{ color: "var(--ink-secondary)" }}>
                            (+{run.growth.toFixed(run.growth < 10 ? 2 : 1)}%)
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-1.5 sm:pr-5" style={{ minWidth: 96 }}>
                        <div className="h-1.5 rounded-full" style={{ width: `${width}%`, backgroundColor: RUN_COLOR[runKey], opacity: 0.85 }} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.length > 14 && (
            <button type="button" onClick={() => setExpanded((v) => !v)} className="btn-secondary mt-3 text-xs">
              {expanded ? "Show 14 days" : `Show all ${rows.length} days`}
            </button>
          )}
        </>
      )}
    </Section>
  );
}
