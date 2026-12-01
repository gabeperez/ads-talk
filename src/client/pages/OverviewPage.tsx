import {
  ArrowUpRight,
  ChartLineUp,
  Flame,
  PlugsConnected,
  ShieldWarning,
  WarningCircle,
} from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { StudioChartTooltip } from "../components/StudioTooltip.tsx";
import type { WorkspaceOutletContext } from "../components/WorkspaceLayout.tsx";
import { ApiError, apiFetch, formatMoney, formatNumber } from "../lib/api.ts";

interface OverviewData {
  dateRange: { startDate: string; endDate: string };
  currency: string;
  attributionWindow: string;
  totals: {
    spend: number;
    revenue: number;
    blendedMer: number;
    blendedCac: number;
    roas: number;
    ctr: number;
    reach: number;
    impressions: number;
    conversions: number;
    monthlyBudgetTarget: number | null;
    budgetPacingPct: number | null;
  };
  trend: Array<{ label: string; metrics: { spend: number; revenue: number; cpa: number } }>;
  byChannel: Array<{
    key: string;
    label: string;
    metrics: { spend: number; revenue: number; conversions: number; cpa: number; roas: number; ctr: number };
  }>;
  boostCandidates: Array<{
    id: string;
    title: string;
    channel: string;
    metrics: { organicEngagementRate: number; reach: number };
  }>;
  fatigueWatch: Array<{
    creativeId: string;
    title: string;
    channel: string;
    reason: string;
    threeDaySpend: number;
  }>;
  pendingApprovalCount: number;
}

interface ExplainData {
  deltas: { cpaPct: number; roasPct: number; cpmPct: number; ctrPct: number; cvrPct: number };
  primaryDriver: { factor: string; impactPct: number };
}

export function OverviewPage() {
  const { workspace, days } = useOutletContext<WorkspaceOutletContext>();
  const navigate = useNavigate();
  const [data, setData] = useState<OverviewData | null>(null);
  const [explain, setExplain] = useState<ExplainData | null>(null);
  const [prompt, setPrompt] = useState("");
  const [buildingDash, setBuildingDash] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    Promise.all([
      apiFetch<OverviewData>(`/api/w/${workspace.id}/overview?days=${days}`),
      apiFetch<ExplainData>(`/api/w/${workspace.id}/explain-change?days=${days}`),
    ])
      .then(([ov, ex]) => {
        if (!active) return;
        setData(ov);
        setExplain(ex);
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.message : "Failed to load overview");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [workspace.id, days]);

  const handleQuickDashboard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    setBuildingDash(true);
    try {
      const res = await apiFetch<{ id: string }>(`/api/w/${workspace.id}/dashboards/generate`, {
        method: "POST",
        body: JSON.stringify({ prompt: prompt.trim() }),
      });
      navigate(`/w/${workspace.id}/dashboards?id=${res.id}`);
    } finally {
      setBuildingDash(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
          Loading verified metrics for {workspace.name}...
        </p>
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="studio-surface h-24 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="studio-surface p-6">
        <p className="font-semibold" style={{ color: "var(--status-danger)" }}>
          Could not load workspace overview
        </p>
        <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
          {error}
        </p>
      </div>
    );
  }

  const hasData = data.totals.spend > 0 || data.totals.revenue > 0 || data.totals.impressions > 0 || data.totals.reach > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-2xl font-medium md:text-3xl">Command Center</h1>
          <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
            {data.dateRange.startDate} to {data.dateRange.endDate} · Attribution: {data.attributionWindow}
          </p>
        </div>
        {data.pendingApprovalCount > 0 && (
          <Link to={`/w/${workspace.id}/approvals`} className="btn-primary">
            <ShieldWarning size={18} aria-hidden="true" />
            {data.pendingApprovalCount} Pending Approval{data.pendingApprovalCount > 1 ? "s" : ""}
          </Link>
        )}
      </div>

      {/* Prompt-to-Dashboard quick bar */}
      <form onSubmit={handleQuickDashboard} className="studio-surface flex flex-col gap-2 p-3 sm:flex-row">
        <label htmlFor="quick-dash-prompt" className="sr-only">
          Build a dynamic dashboard from a question
        </label>
        <input
          id="quick-dash-prompt"
          type="text"
          placeholder="Build a dashboard on demand, e.g. 'Compare Meta vs TikTok CPA by creative format over 30 days'"
          className="studio-input flex-1"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <button type="submit" disabled={buildingDash} className="btn-teal shrink-0">
          <ChartLineUp size={18} aria-hidden="true" />
          {buildingDash ? "Building..." : "Build Dashboard"}
        </button>
      </form>

      {/* Honest Empty State when workspace has no synced channels or CSVs yet */}
      {!hasData && (
        <section className="studio-surface p-7">
          <h2 className="font-display text-xl font-medium">No channel data ingested yet</h2>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
            Connect Meta Ads, GA4, TikTok Business MCP, Google Ads, LinkedIn, or X Ads, or drop a
            CSV export (UTF-8 or Japanese Shift-JIS) to populate your live marketing ledger.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link to={`/w/${workspace.id}/settings?tab=connections`} className="btn-primary">
              <PlugsConnected size={18} aria-hidden="true" />
              Connect Channels or Upload CSV
            </Link>
            <Link to={`/w/${workspace.id}/settings?tab=mcp`} className="btn-secondary">
              Connect Claude / ChatGPT / Gemini MCP
            </Link>
          </div>
        </section>
      )}

      {/* Primary KPI Strip */}
      <section aria-label="Key performance metrics" className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <div className="studio-surface p-4">
          <p className="text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>Total Ad Spend</p>
          <p className="mt-1.5 font-mono-num text-2xl font-medium">
            {formatMoney(data.totals.spend, data.currency)}
          </p>
          {data.totals.budgetPacingPct !== null && (
            <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--brand-teal)" }}>
              {data.totals.budgetPacingPct}% of target
            </p>
          )}
        </div>
        <div className="studio-surface p-4">
          <p className="text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>Blended Revenue</p>
          <p className="mt-1.5 font-mono-num text-2xl font-medium">
            {formatMoney(data.totals.revenue, data.currency)}
          </p>
          <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
            {formatNumber(data.totals.conversions)} conversions
          </p>
        </div>
        <div className="studio-surface p-4">
          <p className="text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>Blended MER</p>
          <p className="mt-1.5 font-mono-num text-2xl font-medium">{data.totals.blendedMer}x</p>
          <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
            ROAS: {data.totals.roas}x
          </p>
        </div>
        <div className="studio-surface p-4">
          <p className="text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>Blended CPA</p>
          <p className="mt-1.5 font-mono-num text-2xl font-medium">
            {formatMoney(data.totals.blendedCac, data.currency)}
          </p>
          <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
            CTR: {data.totals.ctr}%
          </p>
        </div>
        <div className="studio-surface col-span-2 p-4 lg:col-span-1">
          <p className="text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>Total Reach</p>
          <p className="mt-1.5 font-mono-num text-2xl font-medium">{formatNumber(data.totals.reach)}</p>
          <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
            {formatNumber(data.totals.impressions)} impr.
          </p>
        </div>
      </section>

      {/* Main Chart + CPA Decomposition Sidebar */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="studio-surface p-5 lg:col-span-8">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg font-medium">Daily Spend vs. Revenue</h2>
            <span className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
              {data.currency}
            </span>
          </div>
          <div className="mt-4 h-72 w-full">
            {data.trend.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={data.trend.map((r) => ({
                    date: r.label,
                    spend: r.metrics.spend,
                    revenue: r.metrics.revenue,
                  }))}
                >
                  <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" />
                  <XAxis dataKey="date" tick={{ fill: "var(--ink-secondary)", fontSize: 12 }} />
                  <YAxis tick={{ fill: "var(--ink-secondary)", fontSize: 12 }} />
                  <Tooltip content={<StudioChartTooltip currency={data.currency} />} />
                  <Area isAnimationActive={false} type="monotone" dataKey="revenue" stroke="var(--chart-1)" fill="var(--brand-teal-tint)" strokeWidth={2} />
                  <Area isAnimationActive={false} type="monotone" dataKey="spend" stroke="var(--chart-2)" fill="var(--accent-orange-tint)" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm" style={{ color: "var(--ink-secondary)" }}>
                Sync a channel or upload a CSV to plot daily spend and revenue.
              </div>
            )}
          </div>
        </section>

        {/* Daily Habits: CPA Root Cause + Fatigue Watch + Boost Candidates */}
        <aside className="space-y-4 lg:col-span-4">
          <div className="studio-surface p-5">
            <h2 className="font-display text-base font-medium">CPA Root-Cause Decomposition</h2>
            {explain ? (
              <div className="mt-3 space-y-2 text-sm">
                <p style={{ color: "var(--ink-secondary)" }}>
                  Primary driver:{" "}
                  <strong style={{ color: "var(--ink-primary)" }}>{explain.primaryDriver.factor}</strong>
                </p>
                <div className="grid grid-cols-3 gap-2 pt-1 font-mono-num text-xs">
                  <div className="studio-sunken p-2">
                    <span className="block" style={{ color: "var(--ink-secondary)" }}>CPM</span>
                    <span>{explain.deltas.cpmPct > 0 ? "+" : ""}{explain.deltas.cpmPct}%</span>
                  </div>
                  <div className="studio-sunken p-2">
                    <span className="block" style={{ color: "var(--ink-secondary)" }}>CTR</span>
                    <span>{explain.deltas.ctrPct > 0 ? "+" : ""}{explain.deltas.ctrPct}%</span>
                  </div>
                  <div className="studio-sunken p-2">
                    <span className="block" style={{ color: "var(--ink-secondary)" }}>CVR</span>
                    <span>{explain.deltas.cvrPct > 0 ? "+" : ""}{explain.deltas.cvrPct}%</span>
                  </div>
                </div>
              </div>
            ) : (
              <p className="mt-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
                Needs two consecutive periods of paid data.
              </p>
            )}
          </div>

          <div className="studio-surface p-5">
            <div className="flex items-center gap-2">
              <WarningCircle size={18} style={{ color: "var(--status-warning)" }} aria-hidden="true" />
              <h2 className="font-display text-base font-medium">3-Day Fatigue Watch</h2>
            </div>
            {data.fatigueWatch.length === 0 ? (
              <p className="mt-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
                No active creatives show 3 consecutive days of rising frequency + falling CTR.
              </p>
            ) : (
              <ul className="mt-3 space-y-2 text-xs">
                {data.fatigueWatch.map((f) => (
                  <li key={f.creativeId} className="studio-sunken p-2.5">
                    <p className="font-semibold">{f.title}</p>
                    <p className="mt-0.5" style={{ color: "var(--ink-secondary)" }}>{f.reason}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="studio-surface p-5">
            <div className="flex items-center gap-2">
              <Flame size={18} style={{ color: "var(--accent-orange)" }} aria-hidden="true" />
              <h2 className="font-display text-base font-medium">Organic Boost Candidates</h2>
            </div>
            {data.boostCandidates.length === 0 ? (
              <p className="mt-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
                Connect IG, FB, TikTok, or YouTube Organic to flag top-performing organic posts ready for paid amplification.
              </p>
            ) : (
              <ul className="mt-3 space-y-2 text-xs">
                {data.boostCandidates.map((b) => (
                  <li key={b.id} className="studio-sunken flex items-center justify-between gap-2 p-2.5">
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{b.title}</p>
                      <p className="font-mono-num" style={{ color: "var(--ink-secondary)" }}>
                        {b.channel} · {b.metrics.organicEngagementRate}% eng
                      </p>
                    </div>
                    <Link
                      to={`/w/${workspace.id}/approvals?boost=${b.id}`}
                      className="inline-flex shrink-0 items-center gap-1 font-semibold underline"
                      style={{ color: "var(--brand-teal)" }}
                    >
                      Draft <ArrowUpRight size={12} aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>

      {/* Cross-Channel Rollup Table */}
      <section className="studio-surface overflow-hidden">
        <div className="border-b px-5 py-4" style={{ borderColor: "var(--border-subtle)" }}>
          <h2 className="font-display text-lg font-medium">Channel Rollup</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr style={{ backgroundColor: "var(--bg-sunken)", color: "var(--ink-secondary)" }}>
                <th className="px-5 py-3 font-semibold">Channel</th>
                <th className="px-4 py-3 text-right font-semibold">Spend</th>
                <th className="px-4 py-3 text-right font-semibold">Revenue</th>
                <th className="px-4 py-3 text-right font-semibold">ROAS</th>
                <th className="px-4 py-3 text-right font-semibold">Conv.</th>
                <th className="px-4 py-3 text-right font-semibold">CPA</th>
                <th className="px-5 py-3 text-right font-semibold">CTR</th>
              </tr>
            </thead>
            <tbody>
              {data.byChannel.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center" style={{ color: "var(--ink-secondary)" }}>
                    No channel rows in this date window.
                  </td>
                </tr>
              ) : (
                data.byChannel.map((row) => (
                  <tr key={row.key} className="border-t" style={{ borderColor: "var(--border-subtle)" }}>
                    <td className="px-5 py-3 font-medium">{row.label}</td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatMoney(row.metrics.spend, data.currency)}</td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatMoney(row.metrics.revenue, data.currency)}</td>
                    <td className="px-4 py-3 text-right font-mono-num">{row.metrics.roas}x</td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatNumber(row.metrics.conversions)}</td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatMoney(row.metrics.cpa, data.currency)}</td>
                    <td className="px-5 py-3 text-right font-mono-num">{row.metrics.ctr}%</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
