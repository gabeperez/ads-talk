import { CaretDown, CaretUp, DownloadSimple } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { CampaignDetailResponse, CampaignRow, CreativeRow, ReportQuery } from "../../../core/report-types.ts";
import { ApiError, apiFetch } from "../../lib/api.ts";
import { StudioChartTooltip } from "../StudioTooltip.tsx";
import { Thumb } from "./Creatives.tsx";
import { channelLabel, deltaPct, deltaTone, downloadCsv, formatDelta, median, money, num, shortDate, toneColor } from "./format.ts";
import { fmtMetric, type MetricDef, METRICS } from "./metrics.ts";
import { ChannelChip, EmptyNote, Modal, Section, Sparkline, StatTile } from "./ui.tsx";

type SortKey =
  | "name"
  | "spend"
  | "impressions"
  | "clicks"
  | "ctr"
  | "cpc"
  | "cpm"
  | "landingPageViews"
  | "conversions"
  | "cpa"
  | "roas"
  | "frequency";

const COLUMNS: Array<{ key: Exclude<SortKey, "name">; def: MetricDef }> = [
  { key: "spend", def: METRICS.spend! },
  { key: "impressions", def: METRICS.impressions! },
  { key: "clicks", def: METRICS.clicks! },
  { key: "ctr", def: METRICS.ctr! },
  { key: "cpc", def: METRICS.cpc! },
  { key: "cpm", def: METRICS.cpm! },
  { key: "landingPageViews", def: METRICS.landingPageViews! },
  { key: "conversions", def: METRICS.conversions! },
  { key: "cpa", def: METRICS.cpa! },
  { key: "roas", def: METRICS.roas! },
  { key: "frequency", def: METRICS.frequency! },
];

type Bench = { label: string; tone: "good" | "bad" | "flat"; basis: string } | null;

function benchmark(row: CampaignRow, medCpa: number | null, medCtr: number | null): Bench {
  const m = row.metrics;
  if (m.conversions > 0 && medCpa) {
    const r = m.cpa / medCpa;
    if (r <= 0.8) return { label: "Cheaper", tone: "good", basis: "cost per conversion below the median of these campaigns" };
    if (r >= 1.25) return { label: "Pricier", tone: "bad", basis: "cost per conversion above the median of these campaigns" };
    return { label: "Typical", tone: "flat", basis: "cost per conversion near the median of these campaigns" };
  }
  if (m.impressions >= 1000 && medCtr) {
    const r = m.ctr / medCtr;
    if (r >= 1.25) return { label: "Strong CTR", tone: "good", basis: "click rate above the median of these campaigns" };
    if (r <= 0.8) return { label: "Weak CTR", tone: "bad", basis: "click rate below the median of these campaigns" };
    return { label: "Typical CTR", tone: "flat", basis: "click rate near the median of these campaigns" };
  }
  return null;
}

export function CampaignTable({
  campaigns,
  currency,
  onOpen,
}: {
  campaigns: CampaignRow[];
  currency: string;
  onOpen: (row: CampaignRow) => void;
}) {
  const [sortKey, setSortKey] = useState<SortKey>("spend");
  const [asc, setAsc] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const medCpa = useMemo(() => median(campaigns.filter((c) => c.metrics.conversions > 0).map((c) => c.metrics.cpa)), [campaigns]);
  const medCtr = useMemo(() => median(campaigns.filter((c) => c.metrics.impressions >= 1000).map((c) => c.metrics.ctr)), [campaigns]);
  const hasRevenue = campaigns.some((c) => c.metrics.revenue > 0);
  const hasLpv = campaigns.some((c) => c.metrics.landingPageViews > 0);
  const cols = COLUMNS.filter((c) => (c.key === "roas" ? hasRevenue : c.key === "landingPageViews" ? hasLpv : true));

  const sorted = useMemo(() => {
    const val = (r: CampaignRow) => {
      if (sortKey === "name") return r.name.toLowerCase();
      const def = METRICS[sortKey]!;
      if (def.available && !def.available(r.metrics)) return asc ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
      return r.metrics[sortKey];
    };
    return [...campaigns].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const cmp = typeof x === "string" ? x.localeCompare(String(y)) : (x as number) - (y as number);
      return asc ? cmp : -cmp;
    });
  }, [campaigns, sortKey, asc]);
  const visible = showAll ? sorted : sorted.slice(0, 25);

  const setSort = (k: SortKey) => {
    if (k === sortKey) setAsc((v) => !v);
    else {
      setSortKey(k);
      // Costs read best cheapest first; everything else biggest first.
      setAsc(k === "name" || k === "cpa" || k === "cpc" || k === "cpm");
    }
  };

  const exportCsv = () =>
    downloadCsv(
      "campaigns.csv",
      ["Campaign", "Channel", "Account", "Objective", "Status", ...cols.map((c) => c.def.label)],
      sorted.map((r) => [
        r.name,
        channelLabel(r.channel),
        r.accountName,
        r.objective ?? "",
        r.status,
        ...cols.map((c) => {
          const v = r.metrics[c.key];
          return c.def.available && !c.def.available(r.metrics) ? "" : Number(v.toFixed(4));
        }),
      ]),
    );

  return (
    <Section
      title="Campaigns"
      caption={
        <>
          How to read the columns: CTR is clicks divided by impressions, CPC is cost per click, CPM is cost per 1,000
          impressions, CPA is cost per conversion, and frequency is how many times the average person saw an ad. The
          pill compares each campaign with the median of the campaigns shown, not with an industry benchmark.
        </>
      }
      actions={
        <button type="button" onClick={exportCsv} className="btn-secondary text-xs" disabled={campaigns.length === 0}>
          <DownloadSimple size={14} aria-hidden="true" />
          CSV
        </button>
      }
    >
      {campaigns.length === 0 ? (
        <EmptyNote>No campaigns with activity in this range for the current selection.</EmptyNote>
      ) : (
        <>
          <div className="-mx-4 overflow-x-auto sm:-mx-5">
            <table className="w-full min-w-[960px] text-left text-sm">
              <thead>
                <tr style={{ backgroundColor: "var(--bg-sunken)", color: "var(--ink-secondary)" }}>
                  <Th label="Campaign" k="name" sortKey={sortKey} asc={asc} onSort={setSort} left />
                  {cols.map((c) => (
                    <Th key={c.key} label={c.def.short} title={c.def.tip} k={c.key} sortKey={sortKey} asc={asc} onSort={setSort} />
                  ))}
                  <th scope="col" className="px-3 py-2 text-right text-xs font-semibold">
                    Spend trend
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const b = benchmark(r, medCpa, medCtr);
                  const spendD = deltaPct(r.metrics.spend, r.previous?.spend);
                  return (
                    <tr
                      key={r.id}
                      className="cursor-pointer border-t hover:bg-[var(--bg-sunken)]"
                      style={{ borderColor: "var(--border-subtle)" }}
                      onClick={() => onOpen(r)}
                    >
                      <td className="max-w-[18rem] px-4 py-2.5 sm:pl-5">
                        <button type="button" onClick={() => onOpen(r)} className="block max-w-full truncate text-left font-semibold underline-offset-2 hover:underline" title={r.name}>
                          {r.name}
                        </button>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                          {channelLabel(r.channel)}
                          {r.objective && <ChannelChip label={r.objective.toLowerCase().replace(/^outcome_/, "").replace(/_/g, " ")} />}
                          <ChannelChip label={r.status.toLowerCase()} />
                          {b && (
                            <span className="label-pill" title={b.basis} style={{ color: toneColor(b.tone), border: `1px solid ${toneColor(b.tone)}` }}>
                              {b.label}
                            </span>
                          )}
                        </span>
                      </td>
                      {cols.map((c) => (
                        <td key={c.key} className="px-3 py-2.5 text-right font-mono-num text-xs whitespace-nowrap">
                          {fmtMetric(c.def, r.metrics, currency)}
                          {c.key === "spend" && spendD !== null && (
                            <span className="block text-[10px]" style={{ color: "var(--ink-secondary)" }}>
                              {formatDelta(spendD)}
                            </span>
                          )}
                        </td>
                      ))}
                      <td className="px-3 py-2.5 text-right">
                        <Sparkline values={r.spark} width={72} height={22} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {sorted.length > 25 && (
            <button type="button" onClick={() => setShowAll((v) => !v)} className="btn-secondary mt-3 text-xs">
              {showAll ? "Show top 25" : `Show all ${sorted.length} campaigns`}
            </button>
          )}
        </>
      )}
    </Section>
  );
}

function Th({
  label,
  title,
  k,
  sortKey,
  asc,
  onSort,
  left = false,
}: {
  label: string;
  title?: string;
  k: SortKey;
  sortKey: SortKey;
  asc: boolean;
  onSort: (k: SortKey) => void;
  left?: boolean;
}) {
  const active = k === sortKey;
  return (
    <th scope="col" aria-sort={active ? (asc ? "ascending" : "descending") : "none"} className={`px-3 py-1 text-xs font-semibold ${left ? "text-left sm:pl-5" : "text-right"}`}>
      <button type="button" title={title} onClick={() => onSort(k)} className={`inline-flex min-h-[36px] items-center gap-0.5 ${left ? "" : "justify-end"}`}>
        {label}
        {active && (asc ? <CaretUp size={12} aria-hidden="true" /> : <CaretDown size={12} aria-hidden="true" />)}
      </button>
    </th>
  );
}

export function CampaignDetailModal({
  workspaceId,
  campaign,
  query,
  currency,
  onClose,
  onOpenCreative,
}: {
  workspaceId: string;
  campaign: CampaignRow | null;
  query: ReportQuery;
  currency: string;
  onClose: () => void;
  onOpenCreative: (c: CreativeRow) => void;
}) {
  const [detail, setDetail] = useState<CampaignDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!campaign) {
      setDetail(null);
      setError(null);
      return;
    }
    let active = true;
    const qs = new URLSearchParams({ startDate: query.startDate, endDate: query.endDate, compare: query.compare });
    apiFetch<CampaignDetailResponse>(`/api/w/${workspaceId}/report/campaigns/${encodeURIComponent(campaign.id)}?${qs.toString()}`)
      .then((d) => active && setDetail(d))
      .catch((err) => active && setError(err instanceof ApiError ? err.message : "Could not load this campaign"));
    return () => {
      active = false;
    };
  }, [campaign, workspaceId, query.startDate, query.endDate, query.compare]);

  const row = detail?.campaign ?? campaign;
  return (
    <Modal open={Boolean(campaign)} title={campaign?.name ?? "Campaign"} onClose={onClose} wide>
      {row && (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-1.5 text-xs">
            <ChannelChip label={channelLabel(row.channel)} />
            <ChannelChip label={row.accountName} />
            {row.objective && <ChannelChip label={row.objective.toLowerCase().replace(/^outcome_/, "").replace(/_/g, " ")} />}
            <ChannelChip label={row.status.toLowerCase()} />
            {row.dailyBudget !== null && <ChannelChip label={`${money(row.dailyBudget, currency)} a day`} />}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(["spend", "impressions", "clicks", "ctr", "landingPageViews", "conversions", "cpa", "frequency"] as const).map((k) => {
              const def = METRICS[k]!;
              const d = row.previous ? deltaPct(row.metrics[k], row.previous[k]) : null;
              return (
                <StatTile
                  key={k}
                  label={def.label}
                  tip={def.tip}
                  value={fmtMetric(def, row.metrics, currency)}
                  sub={d !== null ? <span style={{ color: toneColor(deltaTone(d, def.higherIsBetter)) }}>{formatDelta(d)} vs before</span> : undefined}
                />
              );
            })}
          </div>

          {error && (
            <p className="text-sm" style={{ color: "var(--status-danger)" }}>
              {error}
            </p>
          )}
          {!detail && !error && <div className="studio-sunken h-48 animate-pulse" aria-label="Loading campaign detail" />}

          {detail && (
            <>
              <div>
                <h3 className="text-sm font-semibold">Daily spend and conversions</h3>
                <div className="mt-2 h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={detail.daily.map((d) => ({ label: shortDate(d.date), spend: d.spend, conversions: d.conversions }))}>
                      <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" />
                      <XAxis dataKey="label" tick={{ fill: "var(--ink-secondary)", fontSize: 11 }} minTickGap={16} />
                      <YAxis yAxisId="s" tick={{ fill: "var(--ink-secondary)", fontSize: 11 }} tickFormatter={(v: number) => num(v)} width={44} />
                      <YAxis yAxisId="c" orientation="right" tick={{ fill: "var(--ink-secondary)", fontSize: 11 }} width={32} />
                      <Tooltip content={<StudioChartTooltip currency={currency} />} />
                      <Area yAxisId="s" isAnimationActive={false} type="monotone" dataKey="spend" name="Spend" stroke="var(--chart-1)" fill="var(--brand-teal-tint)" />
                      <Area yAxisId="c" isAnimationActive={false} type="monotone" dataKey="conversions" name="Conversions" stroke="var(--chart-2)" fill="transparent" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {detail.adGroups.length > 0 && (
                <div>
                  <h3 className="text-sm font-semibold">Ad sets</h3>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full min-w-[560px] text-left text-xs">
                      <thead>
                        <tr style={{ color: "var(--ink-secondary)" }}>
                          <th className="py-1.5 pr-2 font-semibold">Ad set</th>
                          <th className="px-2 py-1.5 text-right font-semibold">Spend</th>
                          <th className="px-2 py-1.5 text-right font-semibold">Clicks</th>
                          <th className="px-2 py-1.5 text-right font-semibold">CTR</th>
                          <th className="px-2 py-1.5 text-right font-semibold">Conv.</th>
                          <th className="py-1.5 pl-2 text-right font-semibold">CPA</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.adGroups.map((g) => (
                          <tr key={g.id} className="border-t" style={{ borderColor: "var(--border-subtle)" }}>
                            <td className="max-w-[16rem] truncate py-2 pr-2 font-semibold" title={g.name}>
                              {g.name}
                            </td>
                            <td className="px-2 py-2 text-right font-mono-num">{money(g.metrics.spend, currency)}</td>
                            <td className="px-2 py-2 text-right font-mono-num">{num(g.metrics.clicks)}</td>
                            <td className="px-2 py-2 text-right font-mono-num">{fmtMetric(METRICS.ctr!, g.metrics, currency)}</td>
                            <td className="px-2 py-2 text-right font-mono-num">{num(g.metrics.conversions)}</td>
                            <td className="py-2 pl-2 text-right font-mono-num">{fmtMetric(METRICS.cpa!, g.metrics, currency)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div>
                <h3 className="text-sm font-semibold">Ads</h3>
                {detail.creatives.length === 0 ? (
                  <EmptyNote>No ad-level rows for this campaign in the range.</EmptyNote>
                ) : (
                  <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {detail.creatives.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          onClick={() => onOpenCreative(c)}
                          className="flex w-full items-center gap-3 rounded-lg border p-2 text-left"
                          style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-sunken)" }}
                        >
                          <Thumb c={c} size={48} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold">{c.title}</span>
                            <span className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                              {money(c.metrics.spend, currency)} · {num(c.metrics.clicks)} clicks · {num(c.metrics.conversions)} conv.
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {detail.breakdownsNote && (
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                  {detail.breakdownsNote}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
