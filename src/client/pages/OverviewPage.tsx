import { ArrowUpRight, ChartLineUp, CheckCircle, Flame, PlugsConnected, ShieldWarning, WarningCircle } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import { buildBottomLine } from "../../core/report-insights.ts";
import type { CampaignRow, CreativeRow, ReportResponse } from "../../core/report-types.ts";
import { CampaignDetailModal, CampaignTable } from "../components/report/Campaigns.tsx";
import { compareCaption, ControlBar } from "../components/report/ControlBar.tsx";
import { CreativeBoard, CreativeModal } from "../components/report/Creatives.tsx";
import { Breakdowns, DailyTable, WebSection, WhenItSells } from "../components/report/Details.tsx";
import { KpiBoard } from "../components/report/Kpi.tsx";
import { DataFooter, DatePill, type NavItem, SECTION_ICONS, SectionNav } from "../components/report/ReportChrome.tsx";
import { SocialSection } from "../components/report/Social.tsx";
import { ChannelCards, FunnelCard, TrendChart } from "../components/report/Performance.tsx";
import { BottomLine, BudgetBand, PaceCard } from "../components/report/Summary.tsx";
import { reportQueryString, useReportState } from "../components/report/useReportState.ts";
import type { WorkspaceOutletContext } from "../components/WorkspaceLayout.tsx";
import { ApiError, apiFetch, formatMoney } from "../lib/api.ts";

// Still used by the Dashboards page for its account filter.
export interface PortfolioAccountSummary {
  connectionId: string;
  liveSync: boolean;
  syncStatus: string | null;
  syncProgress: string | null;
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

function hasActivity(r: ReportResponse): boolean {
  const t = r.totals;
  return t.spend > 0 || t.impressions > 0 || t.sessions > 0 || t.revenue > 0 || t.organicEngagements > 0;
}

export function OverviewPage() {
  const { workspace, days, setDays } = useOutletContext<WorkspaceOutletContext>();
  const navigate = useNavigate();
  const state = useReportState(days, setDays);
  const { query } = state;
  const qs = reportQueryString(query);

  const [report, setReport] = useState<ReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [openCampaign, setOpenCampaign] = useState<CampaignRow | null>(null);
  const [openCreative, setOpenCreative] = useState<CreativeRow | null>(null);
  const [prompt, setPrompt] = useState("");
  const [buildingDash, setBuildingDash] = useState(false);
  const autoSyncedRef = useRef<string | null>(null);
  const pollRef = useRef<number | null>(null);

  const loadReport = useCallback(async () => {
    const r = await apiFetch<ReportResponse>(`/api/w/${workspace.id}/report?${qs}`);
    setReport(r);
    return r;
  }, [workspace.id, qs]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    loadReport()
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.message : "Could not load the report");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [loadReport]);

  const stopPolling = () => {
    if (pollRef.current !== null) window.clearInterval(pollRef.current);
    pollRef.current = null;
  };
  useEffect(() => stopPolling, []);

  // Syncs run server side as durable Workflows; the page starts them and polls for progress.
  const pollSyncStatus = useCallback(() => {
    stopPolling();
    setSyncing(true);
    const tick = async () => {
      try {
        const st = await apiFetch<{ active: number; runs: Array<{ status: string; error: string | null }> }>(
          `/api/w/${workspace.id}/sync-status`,
        );
        await loadReport();
        if (st.active > 0) {
          setSyncNotice(`Syncing ${st.active} account${st.active === 1 ? "" : "s"} in the background. Numbers fill in as each month lands.`);
          return;
        }
        stopPolling();
        setSyncing(false);
        const failed = st.runs.filter((r) => r.status === "failed");
        setSyncNotice(
          failed.length > 0
            ? `Sync finished. ${failed.length} account${failed.length === 1 ? "" : "s"} failed: ${failed[0]?.error ?? "see Settings"}`
            : "Sync finished.",
        );
      } catch (err) {
        stopPolling();
        setSyncing(false);
        setSyncNotice(err instanceof ApiError ? err.message : "Could not read sync status");
      }
    };
    void tick();
    pollRef.current = window.setInterval(() => void tick(), 5000);
  }, [workspace.id, loadReport]);

  const runSync = useCallback(
    async (connectionIds?: string[]) => {
      const accounts = report?.options.accounts ?? [];
      const scoped = query.accountIds?.length ? accounts.filter((a) => query.accountIds!.includes(a.accountId)) : accounts;
      const ids = connectionIds ?? scoped.map((a) => a.connectionId);
      if (ids.length === 0) return;
      try {
        const res = await apiFetch<{ started: unknown[]; skipped: Array<{ reason: string }> }>(`/api/w/${workspace.id}/sync-all`, {
          method: "POST",
          body: JSON.stringify({ days: 365, connectionIds: ids }),
        });
        if (res.started.length === 0) {
          setSyncNotice(
            res.skipped.length > 0
              ? `Nothing to sync: ${res.skipped[0]?.reason}. CSV channels update when you upload a file.`
              : "Nothing to sync.",
          );
          return;
        }
        setSyncNotice(`Started syncing ${res.started.length} account${res.started.length === 1 ? "" : "s"} (last 365 days).`);
        pollSyncStatus();
      } catch (err) {
        setSyncNotice(err instanceof ApiError ? err.message : "Sync failed");
      }
    },
    [report?.options.accounts, query.accountIds, workspace.id, pollSyncStatus],
  );

  // Follow syncs already running (for example the 365-day backfill after connecting), and
  // start one once for accounts that have never synced.
  useEffect(() => {
    if (!report) return;
    if (report.freshness.syncingCount > 0) {
      if (pollRef.current === null) pollSyncStatus();
      return;
    }
    const never = report.options.accounts.filter((a) => a.liveSync && !a.lastSyncedAt && a.status === "connected" && !a.syncStatus);
    if (never.length > 0 && autoSyncedRef.current !== workspace.id) {
      autoSyncedRef.current = workspace.id;
      void runSync(never.map((a) => a.connectionId));
    }
  }, [report, workspace.id, pollSyncStatus, runSync]);

  const toggleChannel = (ch: string) => {
    const cur = query.channels ?? [];
    state.setChannels(cur.includes(ch) ? cur.filter((c) => c !== ch) : [...cur, ch]);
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

  if (!report) {
    if (error) {
      return (
        <div className="studio-surface p-6">
          <p className="font-semibold" style={{ color: "var(--status-danger)" }}>
            Could not load the report
          </p>
          <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
            {error}
          </p>
        </div>
      );
    }
    return <ReportSkeleton name={workspace.name} />;
  }

  const currency = report.currency;
  const accounts = report.options.accounts;
  const hasBreakdowns = report.breakdowns.geo.length + report.breakdowns.ageGender.length + report.breakdowns.placement.length > 0;
  const navItems: NavItem[] = [
    { id: "sec-summary", label: "Summary", icon: SECTION_ICONS.summary },
    { id: "sec-trend", label: "Trend", icon: SECTION_ICONS.trend },
    { id: "sec-funnel", label: "Funnel and channels", icon: SECTION_ICONS.funnel },
    { id: "sec-campaigns", label: "Campaigns", icon: SECTION_ICONS.campaigns },
    { id: "sec-creatives", label: "Creatives", icon: SECTION_ICONS.creatives },
    ...(hasBreakdowns ? [{ id: "sec-audience", label: "Audience", icon: SECTION_ICONS.audience }] : []),
    { id: "sec-timing", label: "When it converts", icon: SECTION_ICONS.timing },
    ...(report.web.hasData ? [{ id: "sec-web", label: "Website", icon: SECTION_ICONS.web }] : []),
    ...(report.organic.hasData || report.organicPosts.length > 0 ? [{ id: "sec-social", label: "Organic social", icon: SECTION_ICONS.social }] : []),
    { id: "sec-insights", label: "Watch list", icon: SECTION_ICONS.insights },
    { id: "sec-daily", label: "Daily breakdown", icon: SECTION_ICONS.daily },
  ];
  const active = hasActivity(report);
  const bottomLine = active ? buildBottomLine(report) : [];
  const caption = compareCaption(report, state.preset);
  const brandIds = query.brandIds ?? [];
  const brandOptions = report.options.brands ?? [];
  const oneBrand = brandIds.length === 1 ? brandOptions.find((b) => b.id === brandIds[0]) : undefined;
  const title = oneBrand
    ? `${oneBrand.name} performance`
    : brandIds.length > 1
      ? `${brandIds.length} brands`
      : `${workspace.name} performance`;

  return (
    <div className="report-page space-y-5 xl:pr-14">
      <header className="flex flex-col justify-between gap-3 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-2xl font-medium md:text-3xl">{title}</h1>
          <p className="mt-1 text-xs" style={{ color: "var(--ink-secondary)" }}>
            {brandIds.length > 0 && `${workspace.name} · `}All amounts in {currency}, converted at each day's exchange rate.
          </p>
        </div>
        {report && report.pendingApprovalCount > 0 && (
          <Link to={`/w/${workspace.id}/approvals`} className="btn-primary no-print">
            <ShieldWarning size={18} aria-hidden="true" />
            {report.pendingApprovalCount} pending approval{report.pendingApprovalCount > 1 ? "s" : ""}
          </Link>
        )}
      </header>

      <div id="report-controls" className="scroll-mt-4">
        <ControlBar state={state} report={report} workspaceId={workspace.id} syncing={syncing} onSync={() => void runSync()} />
      </div>

      {loading && (
        <p role="status" className="no-print text-xs" style={{ color: "var(--ink-secondary)" }}>
          Updating the report for the new selection...
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm" style={{ color: "var(--status-danger)" }}>
          {error}
        </p>
      )}

      {syncNotice && (
        <div className="studio-surface no-print flex items-center justify-between gap-3 px-4 py-2 text-xs" style={{ borderColor: "var(--brand-teal)" }}>
          <span className="flex items-center gap-2">
            <CheckCircle size={16} style={{ color: "var(--brand-teal)" }} aria-hidden="true" />
            {syncNotice}
          </span>
          <button type="button" onClick={() => setSyncNotice(null)} className="min-h-[36px] underline" style={{ color: "var(--ink-secondary)" }}>
            Dismiss
          </button>
        </div>
      )}

      {report.notes.length > 0 && (
        <ul className="space-y-1 text-xs" style={{ color: "var(--status-warning)" }}>
          {report.notes.map((n) => (
            <li key={n} className="flex items-start gap-1.5">
              <WarningCircle size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
              {n}
            </li>
          ))}
        </ul>
      )}

      {accounts.length === 0 ? (
        <section className="studio-surface p-6">
          <h2 className="font-display text-xl font-medium">No accounts connected yet</h2>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
            Connect Meta, Google Ads, GA4, TikTok, LinkedIn, or YouTube, or upload a CSV export (UTF-8 or Japanese
            Shift-JIS) to fill this report.
          </p>
          <Link to={`/w/${workspace.id}/settings?tab=connections`} className="btn-primary mt-4">
            <PlugsConnected size={18} aria-hidden="true" />
            Connect accounts
          </Link>
        </section>
      ) : !active ? (
        <section className="studio-surface p-6">
          <h2 className="font-display text-xl font-medium">
            {report.freshness.syncingCount > 0 ? "Pulling your history now" : "No activity in this range"}
          </h2>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
            {report.freshness.syncingCount > 0
              ? `${report.freshness.syncingCount} account${report.freshness.syncingCount === 1 ? " is" : "s are"} syncing. The newest month arrives first, and this page refreshes on its own.`
              : "The selected accounts and campaigns have no spend, impressions, or sessions between these dates. Try a longer range, clear the campaign filter, or sync again."}
          </p>
          {report.freshness.syncingCount === 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className="btn-secondary" onClick={() => state.setPreset("365d")}>
                Show the last 365 days
              </button>
              {(query.campaignIds?.length || query.channels?.length) ? (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    state.setCampaigns([]);
                    state.setChannels([]);
                  }}
                >
                  Clear campaign and channel filters
                </button>
              ) : null}
            </div>
          )}
        </section>
      ) : (
        <>
          <BottomLine lines={bottomLine} />
          <BudgetBand report={report} workspaceId={workspace.id} />
          <div id="sec-summary" className="scroll-mt-4 space-y-5">
            <KpiBoard report={report} caption={caption} />
            <PaceCard cur={report.totals} prev={report.previous} />
          </div>
          <div id="sec-trend" className="scroll-mt-4">
            <TrendChart report={report} />
          </div>
          <div id="sec-funnel" className="grid scroll-mt-4 grid-cols-1 gap-5 xl:grid-cols-2">
            <FunnelCard report={report} />
            <ChannelCards report={report} activeChannels={query.channels ?? []} onToggle={toggleChannel} />
          </div>
          <div id="sec-campaigns" className="scroll-mt-4">
            <CampaignTable campaigns={report.campaigns} currency={currency} onOpen={setOpenCampaign} />
          </div>
          <div id="sec-creatives" className="scroll-mt-4">
            <CreativeBoard creatives={report.creatives} currency={currency} onOpen={setOpenCreative} />
          </div>
          {hasBreakdowns && (
            <div id="sec-audience" className="scroll-mt-4">
              <Breakdowns report={report} campaignsFiltered={Boolean(query.campaignIds?.length)} />
            </div>
          )}
          <div id="sec-timing" className="scroll-mt-4">
            <WhenItSells report={report} />
          </div>
          {report.web.hasData && (
            <div id="sec-web" className="scroll-mt-4">
              <WebSection report={report} />
            </div>
          )}
          {(report.organic.hasData || report.organicPosts.length > 0) && (
            <div id="sec-social" className="scroll-mt-4">
              <SocialSection report={report} onOpen={setOpenCreative} />
            </div>
          )}
          <div id="sec-insights" className="scroll-mt-4">
            <InsightCards workspaceId={workspace.id} report={report} />
          </div>
          <div id="sec-daily" className="scroll-mt-4">
            <DailyTable report={report} />
          </div>
          <DataFooter report={report} />
          <SectionNav items={navItems} />
          <DatePill startDate={report.dateRange.startDate} endDate={report.dateRange.endDate} anchorId="report-controls" />
        </>
      )}

      <form onSubmit={handleQuickDashboard} className="studio-surface no-print flex flex-col gap-2 p-3 sm:flex-row">
        <label htmlFor="quick-dash-prompt" className="sr-only">
          Describe a saved view to build
        </label>
        <input
          id="quick-dash-prompt"
          type="text"
          placeholder="Save a custom view, for example 'All Meta sales campaigns this year'"
          className="studio-input flex-1"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <button type="submit" disabled={buildingDash} className="btn-teal shrink-0">
          <ChartLineUp size={18} aria-hidden="true" />
          {buildingDash ? "Building..." : "Save custom view"}
        </button>
      </form>

      <CampaignDetailModal
        workspaceId={workspace.id}
        campaign={openCampaign}
        query={query}
        currency={currency}
        onClose={() => setOpenCampaign(null)}
        onOpenCreative={setOpenCreative}
      />
      <CreativeModal workspaceId={workspace.id} creative={openCreative} currency={currency} onClose={() => setOpenCreative(null)} />
    </div>
  );
}

// All three cards follow the selected accounts, campaigns, channels and dates.
function InsightCards({ workspaceId, report }: { workspaceId: string; report: ReportResponse }) {
  const cd = report.costDrivers;
  const signed = (v: number) => `${v > 0 ? "+" : ""}${v}%`;
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
      <section className="studio-surface report-section p-5">
        <h2 className="font-display text-base font-medium">What moved cost per conversion</h2>
        {cd ? (
          <div className="mt-3 space-y-3 text-sm">
            <p style={{ color: "var(--ink-secondary)" }}>
              Cost per conversion changed{" "}
              <strong className="font-mono-num" style={{ color: "var(--ink-primary)" }}>
                {signed(cd.deltas.cpaPct)}
              </strong>
              . Biggest driver:{" "}
              <strong style={{ color: "var(--ink-primary)" }}>{cd.drivers[0]?.label ?? "not enough data"}</strong>.
            </p>
            <ul className="space-y-1.5 text-xs">
              {cd.drivers.map((d) => (
                <li key={d.key} className="studio-sunken flex items-center justify-between gap-2 p-2">
                  <span>{d.label}</span>
                  <span
                    className="font-mono-num shrink-0 font-semibold"
                    style={{ color: d.impactPct > 0 ? "var(--status-danger)" : d.impactPct < 0 ? "var(--status-success)" : "var(--ink-secondary)" }}
                    title="Effect on cost per conversion. Positive pushes it up."
                  >
                    {signed(d.impactPct)}
                  </span>
                </li>
              ))}
            </ul>
            {cd.movers.length > 0 && (
              <div>
                <p className="text-xs font-semibold">Campaigns that moved most</p>
                <ul className="mt-1 space-y-1 text-xs">
                  {cd.movers.slice(0, 3).map((m) => (
                    <li key={m.campaignId} className="flex justify-between gap-2">
                      <span className="truncate">{m.name}</span>
                      <span className="font-mono-num shrink-0">
                        {formatMoney(m.cpa, report.currency)} ({signed(m.cpaDeltaPct)})
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              Positive numbers push cost per conversion up. Compared with the {report.compareRange?.label ?? "previous period"}.
            </p>
          </div>
        ) : (
          <p className="mt-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
            {report.compareRange
              ? "Needs paid conversions in both this period and the one before it."
              : "Turn on the comparison to see what changed."}
          </p>
        )}
      </section>

      <section className="studio-surface report-section p-5">
        <div className="flex items-center gap-2">
          <WarningCircle size={18} style={{ color: "var(--status-warning)" }} aria-hidden="true" />
          <h2 className="font-display text-base font-medium">Ad fatigue watch</h2>
        </div>
        {report.fatigue.length === 0 ? (
          <p className="mt-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
            No ad in this selection shows 3 days in a row of rising frequency and falling click rate up to{" "}
            {report.dateRange.endDate}.
          </p>
        ) : (
          <ul className="mt-3 space-y-2 text-xs">
            {report.fatigue.map((f) => (
              <li key={f.creativeId} className="studio-sunken p-2.5">
                <p className="font-semibold">{f.title}</p>
                <p className="mt-0.5" style={{ color: "var(--ink-secondary)" }}>
                  {f.reason} Spent {formatMoney(f.threeDaySpend, report.currency)} in those 3 days.
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="studio-surface report-section p-5">
        <div className="flex items-center gap-2">
          <Flame size={18} style={{ color: "var(--accent-orange)" }} aria-hidden="true" />
          <h2 className="font-display text-base font-medium">Organic posts worth boosting</h2>
        </div>
        {report.boostCandidates.length === 0 ? (
          <p className="mt-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
            {report.organic.hasData
              ? "No unpaid post in this selection stands out yet (needs at least 1.2x the typical engagement rate and 4% or more)."
              : "Select or connect Instagram, a Facebook Page, or YouTube to flag strong organic posts for paid promotion."}
          </p>
        ) : (
          <ul className="mt-3 space-y-2 text-xs">
            {report.boostCandidates.map((b) => (
              <li key={b.creativeId} className="studio-sunken flex items-center justify-between gap-2 p-2.5">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{b.title}</p>
                  <p className="font-mono-num" style={{ color: "var(--ink-secondary)" }}>
                    {b.channel} · {b.engagementRate}% engagement
                  </p>
                </div>
                <Link
                  to={`/w/${workspaceId}/approvals?boost=${b.creativeId}`}
                  className="inline-flex min-h-[44px] shrink-0 items-center gap-1 font-semibold underline"
                  style={{ color: "var(--brand-teal)" }}
                >
                  Draft <ArrowUpRight size={12} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ReportSkeleton({ name }: { name: string }) {
  return (
    <div className="space-y-4" aria-busy="true">
      <p role="status" className="text-sm" style={{ color: "var(--ink-secondary)" }}>
        Loading the report for {name}...
      </p>
      <div className="studio-surface h-20 animate-pulse" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {[1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="studio-surface h-28 animate-pulse" />
        ))}
      </div>
      <div className="studio-surface h-72 animate-pulse" />
      <div className="studio-surface h-96 animate-pulse" />
    </div>
  );
}
