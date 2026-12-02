import {
  ArrowClockwise,
  ArrowUpRight,
  ChartLineUp,
  CheckCircle,
  Flame,
  PlugsConnected,
  ShieldWarning,
  WarningCircle,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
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

export interface PortfolioAccountSummary {
  connectionId: string;
  channel: string;
  accountId: string;
  accountName: string;
  status: string;
  lastSyncedAt: string | null;
  lastError: string | null;
  currency: string;
  metrics: {
    spend: number;
    impressions: number;
    reach: number;
    clicks: number;
    conversions: number;
    revenue: number;
    sessions: number;
    roas: number;
    cpa: number;
    ctr: number;
  };
}

interface OverviewData {
  dateRange: { startDate: string; endDate: string };
  currency: string;
  attributionWindow: string;
  selectedAccountIds: string[];
  accounts: PortfolioAccountSummary[];
  totals: {
    spend: number;
    revenue: number;
    blendedMer: number;
    blendedCac: number;
    roas: number;
    ctr: number;
    reach: number;
    impressions: number;
    clicks: number;
    sessions: number;
    conversions: number;
    monthlyBudgetTarget: number | null;
    budgetPacingPct: number | null;
  };
  trend: Array<{ label: string; metrics: { spend: number; revenue: number; cpa: number; clicks: number; impressions: number } }>;
  byChannel: Array<{
    key: string;
    label: string;
    metrics: { spend: number; revenue: number; conversions: number; cpa: number; roas: number; ctr: number; impressions: number; clicks: number; sessions: number };
  }>;
  byCampaign: Array<{
    key: string;
    label: string;
    currency: string;
    metrics: { spend: number; revenue: number; conversions: number; cpa: number; roas: number; ctr: number; impressions: number; clicks: number };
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

const CHANNEL_LABELS: Record<string, string> = {
  meta_ads: "Meta Ads",
  ga4: "GA4",
  facebook_organic: "FB Page",
  instagram_organic: "Instagram",
  youtube_organic: "YouTube",
  google_ads: "Google Ads",
  tiktok_ads: "TikTok Ads",
  linkedin_ads: "LinkedIn Ads",
  x_ads: "X Ads",
};

export function OverviewPage() {
  const { workspace, days, setDays } = useOutletContext<WorkspaceOutletContext>();
  const navigate = useNavigate();
  const [data, setData] = useState<OverviewData | null>(null);
  const [explain, setExplain] = useState<ExplainData | null>(null);
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>([]);
  const [portfolioTab, setPortfolioTab] = useState<"all" | "paid" | "web" | "social">("all");
  const [portfolioSearch, setPortfolioSearch] = useState("");
  const [prompt, setPrompt] = useState("");
  const [buildingDash, setBuildingDash] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const autoSyncedRef = useRef<string | null>(null);

  const loadOverview = useCallback(
    async (accountFilter: string[]) => {
      setError(null);
      const qs = new URLSearchParams({ days: String(days) });
      if (accountFilter.length > 0) qs.set("accountIds", accountFilter.join(","));
      const [ov, ex] = await Promise.all([
        apiFetch<OverviewData>(`/api/w/${workspace.id}/overview?${qs.toString()}`),
        apiFetch<ExplainData>(`/api/w/${workspace.id}/explain-change?days=${days}`),
      ]);
      setData(ov);
      setExplain(ex);
      return ov;
    },
    [workspace.id, days],
  );

  const runSyncAll = useCallback(
    async (accountsOverride?: PortfolioAccountSummary[]) => {
      const baseAccounts = accountsOverride ?? data?.accounts ?? [];
      const targetAccounts =
        !accountsOverride && selectedAccounts.length > 0
          ? baseAccounts.filter((a) => selectedAccounts.includes(a.accountId))
          : baseAccounts;
      if (targetAccounts.length === 0) return;
      setSyncing(true);
      // Prioritize paid ad accounts first so campaign & spend metrics land in ~2 seconds
      const priority = (ch: string) =>
        ch.endsWith("_ads") ? 0 : ch === "ga4" ? 1 : 2;
      const ordered = [...targetAccounts].sort((a, b) => priority(a.channel) - priority(b.channel));
      const batchSize = 4;
      let totalRows = 0;
      let syncedCount = 0;
      const errors: string[] = [];

      try {
        for (let i = 0; i < ordered.length; i += batchSize) {
          const batch = ordered.slice(i, i + batchSize);
          setSyncNotice(
            `Syncing live data (${Math.min(i + batch.length, ordered.length)} / ${ordered.length} accounts: ${batch.map((b) => b.accountName).join(", ")})...`,
          );
          const res = await apiFetch<{
            ok: boolean;
            totalRows: number;
            results: Array<{ accountName: string; channel: string; rowsUpserted: number; error?: string }>;
          }>(`/api/w/${workspace.id}/sync-all`, {
            method: "POST",
            body: JSON.stringify({
              days: 365,
              connectionIds: batch.map((b) => b.connectionId),
            }),
          });
          totalRows += res.totalRows;
          for (const r of res.results) {
            if (r.error) errors.push(`${r.accountName}: ${r.error}`);
            else syncedCount++;
          }
          // Refresh live dashboard progressively after each batch (so Meta Ads appear immediately!)
          await loadOverview(selectedAccounts);
        }
        if (errors.length > 0) {
          setSyncNotice(
            `Synced ${totalRows} live rows across ${syncedCount} accounts (${errors.length} skipped: ${errors.slice(0, 2).join("; ")}).`,
          );
        } else {
          setSyncNotice(
            `Synced ${totalRows} live metric rows across all ${syncedCount} connected portfolios (last 365 days).`,
          );
        }
      } catch (err) {
        setSyncNotice(err instanceof ApiError ? err.message : "Sync failed");
      } finally {
        setSyncing(false);
      }
    },
    [workspace.id, data?.accounts, loadOverview, selectedAccounts],
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    loadOverview(selectedAccounts)
      .then((ov) => {
        if (!active) return;
        const hasUnsynced = ov.accounts.some((a) => !a.lastSyncedAt && a.status !== "error");
        if (hasUnsynced && autoSyncedRef.current !== workspace.id) {
          autoSyncedRef.current = workspace.id;
          void runSyncAll(ov.accounts);
        }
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
  }, [workspace.id, days, selectedAccounts, loadOverview, runSyncAll]);

  const toggleAccount = (accountId: string) => {
    setSelectedAccounts((prev) =>
      prev.includes(accountId) ? prev.filter((id) => id !== accountId) : [...prev, accountId],
    );
  };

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

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
          Loading live portfolio metrics for {workspace.name}...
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

  const hasData =
    data.totals.spend > 0 ||
    data.totals.revenue > 0 ||
    data.totals.impressions > 0 ||
    data.totals.reach > 0 ||
    data.totals.sessions > 0;

  return (
    <div className="space-y-6">
      {/* Header + Sync Live Data */}
      <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-2xl font-medium md:text-3xl">Live Portfolio Dashboard</h1>
          <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
            {data.dateRange.startDate} to {data.dateRange.endDate} · {data.accounts.length} connected{" "}
            {data.accounts.length === 1 ? "portfolio" : "portfolios"} · Attribution: {data.attributionWindow}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {days < 365 && (
            <button
              type="button"
              onClick={() => setDays(365)}
              className="btn-secondary min-h-[42px] px-3 text-xs"
            >
              Show Full 2026 (365d)
            </button>
          )}
          {data.accounts.length > 0 && (
            <button
              type="button"
              disabled={syncing}
              onClick={() => void runSyncAll()}
              className="btn-teal min-h-[42px]"
            >
              <ArrowClockwise size={17} className={syncing ? "animate-spin" : ""} aria-hidden="true" />
              {syncing ? "Syncing Live Data..." : "Sync Live Data"}
            </button>
          )}
          {data.pendingApprovalCount > 0 && (
            <Link to={`/w/${workspace.id}/approvals`} className="btn-primary min-h-[42px]">
              <ShieldWarning size={18} aria-hidden="true" />
              {data.pendingApprovalCount} Pending Approval{data.pendingApprovalCount > 1 ? "s" : ""}
            </Link>
          )}
        </div>
      </div>

      {syncNotice && (
        <div
          className="studio-surface flex items-center justify-between gap-3 px-4 py-3 text-xs"
          style={{ borderColor: "var(--brand-teal)" }}
        >
          <span className="flex items-center gap-2">
            <CheckCircle size={16} style={{ color: "var(--brand-teal)" }} aria-hidden="true" />
            {syncNotice}
          </span>
          <button
            type="button"
            onClick={() => setSyncNotice(null)}
            className="underline"
            style={{ color: "var(--ink-secondary)" }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Interactive Portfolio / Account Picker Bar */}
      {data.accounts.length > 0 && (() => {
        const isPaid = (ch: string) => ch.endsWith("_ads");
        const isWeb = (ch: string) => ch === "ga4";
        const isSocial = (ch: string) => ch.endsWith("_organic");
        const paidCount = data.accounts.filter((a) => isPaid(a.channel)).length;
        const webCount = data.accounts.filter((a) => isWeb(a.channel)).length;
        const socialCount = data.accounts.filter((a) => isSocial(a.channel)).length;
        const q = portfolioSearch.trim().toLowerCase();
        const visibleAccounts = [...data.accounts]
          .filter((a) => {
            if (portfolioTab === "paid" && !isPaid(a.channel)) return false;
            if (portfolioTab === "web" && !isWeb(a.channel)) return false;
            if (portfolioTab === "social" && !isSocial(a.channel)) return false;
            if (q && !a.accountName.toLowerCase().includes(q) && !a.accountId.toLowerCase().includes(q)) return false;
            return true;
          })
          .sort((a, b) => {
            const scoreA = (a.metrics.spend > 0 ? 1e9 + a.metrics.spend : 0) + (isPaid(a.channel) ? 1e7 : 0) + a.metrics.sessions * 10 + a.metrics.impressions;
            const scoreB = (b.metrics.spend > 0 ? 1e9 + b.metrics.spend : 0) + (isPaid(b.channel) ? 1e7 : 0) + b.metrics.sessions * 10 + b.metrics.impressions;
            return scoreB - scoreA;
          });
        return (
        <section aria-label="Filter by connected portfolio" className="studio-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ["all", `All (${data.accounts.length})`],
                  ["paid", `Ad Accounts (${paidCount})`],
                  ["web", `GA4 (${webCount})`],
                  ["social", `Social (${socialCount})`],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setPortfolioTab(tab)}
                  className="rounded-md px-2.5 py-1 text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: portfolioTab === tab ? "var(--brand-teal-tint)" : "transparent",
                    color: portfolioTab === tab ? "var(--brand-teal)" : "var(--ink-secondary)",
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {data.accounts.length > 6 && (
                <input
                  type="search"
                  value={portfolioSearch}
                  onChange={(e) => setPortfolioSearch(e.target.value)}
                  placeholder="Filter portfolios..."
                  aria-label="Filter connected portfolios"
                  className="studio-input h-8 w-44 py-1 text-xs"
                />
              )}
              {selectedAccounts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedAccounts([])}
                  className="font-semibold underline"
                  style={{ color: "var(--brand-teal)" }}
                >
                  Clear ({selectedAccounts.length})
                </button>
              )}
              <Link
                to={`/w/${workspace.id}/settings?tab=connections`}
                className="underline"
                style={{ color: "var(--ink-secondary)" }}
              >
                + Connect more
              </Link>
            </div>
          </div>

          <div className="mt-3 flex max-h-44 flex-wrap gap-2 overflow-y-auto pr-1">
            <button
              type="button"
              onClick={() => setSelectedAccounts([])}
              className="flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-left text-xs font-semibold transition-colors"
              style={{
                borderColor: selectedAccounts.length === 0 ? "var(--brand-teal)" : "var(--border-subtle)",
                backgroundColor: selectedAccounts.length === 0 ? "var(--brand-teal-tint)" : "var(--bg-sunken)",
                color: "var(--ink-primary)",
              }}
            >
              <span>All Portfolios</span>
              <span className="font-mono-num" style={{ color: "var(--ink-secondary)" }}>
                ({data.accounts.length})
              </span>
            </button>

            {visibleAccounts.map((acc) => {
              const active = selectedAccounts.includes(acc.accountId);
              const stat =
                acc.metrics.spend > 0
                  ? formatMoney(acc.metrics.spend, acc.currency)
                  : acc.metrics.sessions > 0
                    ? `${formatNumber(acc.metrics.sessions)} sess`
                    : acc.metrics.impressions > 0
                      ? `${formatNumber(acc.metrics.impressions)} impr`
                      : acc.lastError
                        ? "Sync error"
                        : acc.lastSyncedAt
                          ? "0 in range"
                          : "Pending sync";
              return (
                <button
                  key={acc.connectionId}
                  type="button"
                  onClick={() => toggleAccount(acc.accountId)}
                  title={acc.lastError || `${acc.accountName} (${acc.accountId})`}
                  className="flex min-h-[44px] items-center gap-2.5 rounded-lg border px-3.5 py-2 text-left text-xs transition-colors"
                  style={{
                    borderColor: active
                      ? "var(--brand-teal)"
                      : acc.lastError
                        ? "var(--status-danger)"
                        : "var(--border-subtle)",
                    backgroundColor: active ? "var(--brand-teal-tint)" : "var(--bg-sunken)",
                  }}
                >
                  <div>
                    <span className="block font-semibold" style={{ color: "var(--ink-primary)" }}>
                      {acc.accountName}
                    </span>
                    <span className="font-mono-num text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                      {CHANNEL_LABELS[acc.channel] || acc.channel} · {stat}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
        );
      })()}

      {/* Honest Empty State when workspace has no connections or no synced data yet */}
      {!hasData && (
        <section className="studio-surface p-6">
          <h2 className="font-display text-xl font-medium">
            {data.accounts.length > 0
              ? syncing
                ? "Pulling live campaign and analytics data..."
                : "No metrics found in this date window"
              : "No channel data ingested yet"}
          </h2>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
            {data.accounts.length > 0
              ? "Try switching the date range to Last 365 days (YTD) or clicking Sync Live Data to pull historical campaigns from your connected Meta, Google Analytics, and social accounts."
              : "Connect Meta Ads, GA4, TikTok, Google Ads, LinkedIn, or X Ads via 1-click sign-in, or upload a CSV export to populate your live dashboard."}
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            {data.accounts.length > 0 ? (
              <>
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => void runSyncAll()}
                  className="btn-primary"
                >
                  <ArrowClockwise size={18} className={syncing ? "animate-spin" : ""} aria-hidden="true" />
                  {syncing ? "Syncing..." : "Sync All Connected Accounts"}
                </button>
                <button type="button" onClick={() => setDays(365)} className="btn-secondary">
                  Expand to Last 365 Days
                </button>
              </>
            ) : (
              <Link to={`/w/${workspace.id}/settings?tab=connections`} className="btn-primary">
                <PlugsConnected size={18} aria-hidden="true" />
                Connect Channels (1-Click OAuth)
              </Link>
            )}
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
          <p className="text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>Attributed Revenue</p>
          <p className="mt-1.5 font-mono-num text-2xl font-medium">
            {formatMoney(data.totals.revenue, data.currency)}
          </p>
          <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
            {formatNumber(data.totals.conversions)} conversions
          </p>
        </div>
        <div className="studio-surface p-4">
          <p className="text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>ROAS / MER</p>
          <p className="mt-1.5 font-mono-num text-2xl font-medium">{data.totals.roas}x</p>
          <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
            MER: {data.totals.blendedMer}x · CPA: {formatMoney(data.totals.blendedCac, data.currency)}
          </p>
        </div>
        <div className="studio-surface p-4">
          <p className="text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>Clicks &amp; CTR</p>
          <p className="mt-1.5 font-mono-num text-2xl font-medium">{formatNumber(data.totals.clicks)}</p>
          <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
            CTR: {data.totals.ctr}%
          </p>
        </div>
        <div className="studio-surface col-span-2 p-4 lg:col-span-1">
          <p className="text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>
            {data.totals.impressions > 0 ? "Impressions & Reach" : "Web Sessions"}
          </p>
          <p className="mt-1.5 font-mono-num text-2xl font-medium">
            {formatNumber(data.totals.impressions > 0 ? data.totals.impressions : data.totals.sessions)}
          </p>
          <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
            {data.totals.reach > 0
              ? `${formatNumber(data.totals.reach)} reach`
              : `${formatNumber(data.totals.sessions)} sessions`}
          </p>
        </div>
      </section>

      {/* Main Chart + Insights Sidebar */}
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
                Sync a channel or expand the date range to plot daily performance.
              </div>
            )}
          </div>
        </section>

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
                No active creatives show 3 consecutive days of rising frequency and falling CTR.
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
                Connect IG, FB, TikTok, or YouTube Organic to flag top organic posts ready for paid amplification.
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

      {/* Live Campaign Performance Breakdown */}
      <section className="studio-surface overflow-hidden">
        <div className="flex items-center justify-between border-b px-5 py-4" style={{ borderColor: "var(--border-subtle)" }}>
          <div>
            <h2 className="font-display text-lg font-medium">Campaign Performance</h2>
            <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              Live campaign breakdown for the selected portfolio and date range.
            </p>
          </div>
          <span className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
            {data.byCampaign.length} campaigns
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr style={{ backgroundColor: "var(--bg-sunken)", color: "var(--ink-secondary)" }}>
                <th className="px-5 py-3 font-semibold">Campaign</th>
                <th className="px-4 py-3 text-right font-semibold">Spend</th>
                <th className="px-4 py-3 text-right font-semibold">Impr.</th>
                <th className="px-4 py-3 text-right font-semibold">Clicks</th>
                <th className="px-4 py-3 text-right font-semibold">CTR</th>
                <th className="px-4 py-3 text-right font-semibold">Conv.</th>
                <th className="px-4 py-3 text-right font-semibold">CPA</th>
                <th className="px-5 py-3 text-right font-semibold">ROAS</th>
              </tr>
            </thead>
            <tbody>
              {data.byCampaign.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center" style={{ color: "var(--ink-secondary)" }}>
                    No campaign rows in this date window yet.
                  </td>
                </tr>
              ) : (
                data.byCampaign.map((row) => (
                  <tr key={row.key} className="border-t" style={{ borderColor: "var(--border-subtle)" }}>
                    <td className="max-w-xs truncate px-5 py-3 font-medium" title={row.label}>
                      {row.label}
                    </td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatMoney(row.metrics.spend, row.currency || data.currency)}</td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatNumber(row.metrics.impressions)}</td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatNumber(row.metrics.clicks)}</td>
                    <td className="px-4 py-3 text-right font-mono-num">{row.metrics.ctr}%</td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatNumber(row.metrics.conversions)}</td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatMoney(row.metrics.cpa, row.currency || data.currency)}</td>
                    <td className="px-5 py-3 text-right font-mono-num">{row.metrics.roas}x</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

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
                <th className="px-4 py-3 text-right font-semibold">Sessions / Impr.</th>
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
                    <td className="px-5 py-3 font-medium">{CHANNEL_LABELS[row.key] || row.label}</td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatMoney(row.metrics.spend, data.currency)}</td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatMoney(row.metrics.revenue, data.currency)}</td>
                    <td className="px-4 py-3 text-right font-mono-num">{row.metrics.roas}x</td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatNumber(row.metrics.conversions)}</td>
                    <td className="px-4 py-3 text-right font-mono-num">
                      {row.metrics.sessions > 0
                        ? `${formatNumber(row.metrics.sessions)} sess`
                        : formatNumber(row.metrics.impressions)}
                    </td>
                    <td className="px-5 py-3 text-right font-mono-num">{row.metrics.ctr}%</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Prompt-to-Dashboard quick bar */}
      <form onSubmit={handleQuickDashboard} className="studio-surface flex flex-col gap-2 p-3 sm:flex-row">
        <label htmlFor="quick-dash-prompt" className="sr-only">
          Build a dynamic dashboard from a question
        </label>
        <input
          id="quick-dash-prompt"
          type="text"
          placeholder="Build a saved custom view, e.g. 'Give me an overview of all SCM Meta campaigns in 2026'"
          className="studio-input flex-1"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <button type="submit" disabled={buildingDash} className="btn-teal shrink-0">
          <ChartLineUp size={18} aria-hidden="true" />
          {buildingDash ? "Building..." : "Save Custom View"}
        </button>
      </form>
    </div>
  );
}
