import { ArrowClockwise, Code, Copy, ShareNetwork, Trash } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router-dom";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { DashboardSpec } from "../../core/dashboard-spec.ts";
import { StudioChartTooltip } from "../components/StudioTooltip.tsx";
import type { WorkspaceOutletContext } from "../components/WorkspaceLayout.tsx";
import { apiFetch, formatMoney, formatNumber } from "../lib/api.ts";
import type { PortfolioAccountSummary } from "./OverviewPage.tsx";

interface CreativeThumbRow {
  id: string;
  channel: string;
  sourceType: "paid" | "organic";
  title: string | null;
  mediaType: string;
  thumbnailUrl: string | null;
  r2MediaKey: string | null;
  spend: number;
  roas: number;
  boostCandidate: boolean;
}

interface SavedDashboard {
  id: string;
  title: string;
  description: string | null;
  promptSource: string | null;
  spec: DashboardSpec;
  pinned: boolean;
  isShared: boolean;
  createdAt: string;
}

interface OverviewSlice {
  currency: string;
  accounts: PortfolioAccountSummary[];
  totals: Record<string, number>;
  trend: Array<{ label: string; metrics: Record<string, number> }>;
  byChannel: Array<{ key: string; label: string; metrics: Record<string, number> }>;
  byCampaign: Array<{ key: string; label: string; currency?: string; metrics: Record<string, number> }>;
}

export function DashboardsPage() {
  const { workspace, days } = useOutletContext<WorkspaceOutletContext>();
  const [params, setParams] = useSearchParams();
  const [dashboards, setDashboards] = useState<SavedDashboard[]>([]);
  const [slice, setSlice] = useState<OverviewSlice | null>(null);
  const [creatives, setCreatives] = useState<CreativeThumbRow[]>([]);
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const [inspectWidgetId, setInspectWidgetId] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [sharePasscode, setSharePasscode] = useState("");
  const [loading, setLoading] = useState(true);

  const selectedId = params.get("id") || dashboards[0]?.id;
  const activeDash = dashboards.find((d) => d.id === selectedId) || dashboards[0];
  const effectiveDays = activeDash ? Math.max(days, activeDash.spec.defaultDateRangeDays || 30) : days;
  const effectiveAccountIds =
    selectedAccounts.length > 0 ? selectedAccounts : activeDash?.spec.accountIds || [];

  const loadAll = async (overrideAccounts?: string[]) => {
    setLoading(true);
    try {
      const dRes = await apiFetch<{ dashboards: SavedDashboard[] }>(`/api/w/${workspace.id}/dashboards`);
      setDashboards(dRes.dashboards);
      const nextDash =
        dRes.dashboards.find((d) => d.id === (params.get("id") || dRes.dashboards[0]?.id)) ||
        dRes.dashboards[0];
      const queryDays = nextDash ? Math.max(days, nextDash.spec.defaultDateRangeDays || 30) : days;
      const acctIds =
        overrideAccounts !== undefined
          ? overrideAccounts
          : selectedAccounts.length > 0
            ? selectedAccounts
            : nextDash?.spec.accountIds || [];
      const qs = new URLSearchParams({ days: String(queryDays) });
      if (acctIds.length > 0) qs.set("accountIds", acctIds.join(","));

      const [ovRes, crRes] = await Promise.all([
        apiFetch<OverviewSlice>(`/api/w/${workspace.id}/overview?${qs.toString()}`),
        apiFetch<{ creatives: CreativeThumbRow[] }>(`/api/w/${workspace.id}/creatives?days=${queryDays}`),
      ]);
      setSlice(ovRes);
      setCreatives(crRes.creatives);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [workspace.id, days, selectedId, selectedAccounts]);

  // Syncs run server side as durable Workflows; start them, then refresh until they finish.
  const handleSyncAll = async () => {
    const accounts = slice?.accounts || [];
    if (accounts.length === 0) return;
    setSyncing(true);
    try {
      await apiFetch(`/api/w/${workspace.id}/sync-all`, {
        method: "POST",
        body: JSON.stringify({ days: 365, connectionIds: accounts.map((a) => a.connectionId) }),
      });
      for (let i = 0; i < 360; i++) {
        await new Promise((r) => setTimeout(r, 5000));
        const st = await apiFetch<{ active: number }>(`/api/w/${workspace.id}/sync-status`);
        await loadAll();
        if (st.active === 0) break;
      }
    } finally {
      setSyncing(false);
    }
  };

  const toggleAccount = (accountId: string) => {
    setSelectedAccounts((prev) =>
      prev.includes(accountId) ? prev.filter((id) => id !== accountId) : [...prev, accountId],
    );
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    setGenerating(true);
    try {
      const res = await apiFetch<{ id: string }>(`/api/w/${workspace.id}/dashboards/generate`, {
        method: "POST",
        body: JSON.stringify({ prompt: prompt.trim() }),
      });
      setPrompt("");
      await loadAll();
      setParams({ id: res.id });
    } finally {
      setGenerating(false);
    }
  };

  const handleShare = async () => {
    if (!activeDash) return;
    const res = await apiFetch<{ shareUrl: string }>(
      `/api/w/${workspace.id}/dashboards/${activeDash.id}/share`,
      {
        method: "POST",
        body: JSON.stringify({
          expiresInDays: 30,
          passcode: sharePasscode.trim() || undefined,
        }),
      },
    );
    setShareUrl(res.shareUrl);
  };

  const handleDelete = async (id: string) => {
    await apiFetch(`/api/w/${workspace.id}/dashboards/${id}`, { method: "DELETE" });
    setShareUrl(null);
    await loadAll();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-2xl font-medium md:text-3xl">Dynamic Dashboards</h1>
          <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
            Filter by any connected portfolio below or prompt a custom cross-channel view ({effectiveDays}d window).
          </p>
        </div>
        <button type="button" disabled={syncing} onClick={() => void handleSyncAll()} className="btn-teal shrink-0">
          <ArrowClockwise size={16} className={syncing ? "animate-spin" : ""} aria-hidden="true" />
          {syncing ? "Syncing Live Data..." : "Sync Live Data"}
        </button>
      </div>

      {slice && slice.accounts.length > 0 && (
        <div className="studio-surface flex flex-wrap items-center gap-2 p-3">
          <button
            type="button"
            onClick={() => setSelectedAccounts([])}
            className="min-h-[38px] rounded-lg border px-3 py-1.5 text-xs font-semibold"
            style={{
              borderColor: effectiveAccountIds.length === 0 ? "var(--brand-teal)" : "var(--border-subtle)",
              backgroundColor: effectiveAccountIds.length === 0 ? "var(--brand-teal-tint)" : "var(--bg-sunken)",
            }}
          >
            All Portfolios ({slice.accounts.length})
          </button>
          {slice.accounts.map((acc) => {
            const active = effectiveAccountIds.includes(acc.accountId);
            return (
              <button
                key={acc.connectionId}
                type="button"
                onClick={() => toggleAccount(acc.accountId)}
                className="min-h-[38px] rounded-lg border px-3 py-1.5 text-xs font-medium"
                style={{
                  borderColor: active ? "var(--brand-teal)" : "var(--border-subtle)",
                  backgroundColor: active ? "var(--brand-teal-tint)" : "var(--bg-sunken)",
                }}
              >
                {acc.accountName}
                {acc.metrics.spend > 0 ? ` · ${formatMoney(acc.metrics.spend, acc.currency)}` : ""}
              </button>
            );
          })}
        </div>
      )}

      <form onSubmit={handleGenerate} className="studio-surface flex flex-col gap-2 p-3 sm:flex-row">
        <label htmlFor="dash-prompt" className="sr-only">
          Describe the dashboard you want to compose
        </label>
        <input
          id="dash-prompt"
          type="text"
          placeholder="e.g., 'Show Meta and TikTok CPA trend, top UGC creatives, and placement breakdown'"
          className="studio-input flex-1"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <button type="submit" disabled={generating} className="btn-primary shrink-0">
          {generating ? "Composing..." : "Compose Dashboard"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>Loading saved dashboards...</p>
      ) : dashboards.length === 0 ? (
        <div className="studio-surface p-7">
          <h2 className="font-display text-lg font-medium">No saved dashboards yet</h2>
          <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
            Enter a question above to compose your first live semantic dashboard, or call <code className="font-mono-num">render_dashboard</code> from Claude or ChatGPT.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <aside className="space-y-2 lg:col-span-3">
            {dashboards.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  setShareUrl(null);
                  setParams({ id: d.id });
                }}
                className="flex min-h-[52px] w-full flex-col items-start rounded-lg border p-3 text-left transition-colors"
                style={{
                  borderColor: d.id === activeDash?.id ? "var(--brand-teal)" : "var(--border-subtle)",
                  backgroundColor: d.id === activeDash?.id ? "var(--brand-teal-tint)" : "var(--bg-surface)",
                }}
              >
                <span className="line-clamp-1 text-sm font-semibold">{d.title}</span>
                <span className="mt-0.5 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                  {d.spec.widgets.length} widgets · {d.spec.defaultDateRangeDays}d
                </span>
              </button>
            ))}
          </aside>

          {activeDash && slice && (
            <section className="space-y-5 lg:col-span-9">
              <div className="studio-surface flex flex-col justify-between gap-4 p-5 md:flex-row md:items-center">
                <div>
                  <h2 className="font-display text-xl font-medium">{activeDash.title}</h2>
                  {activeDash.description && (
                    <p className="mt-1 text-xs" style={{ color: "var(--ink-secondary)" }}>
                      {activeDash.description}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="share-code-opt" className="sr-only">
                    Optional share passcode
                  </label>
                  <input
                    id="share-code-opt"
                    type="text"
                    placeholder="Optional passcode"
                    className="studio-input w-40 text-xs"
                    value={sharePasscode}
                    onChange={(e) => setSharePasscode(e.target.value)}
                  />
                  <button type="button" onClick={handleShare} className="btn-teal">
                    <ShareNetwork size={16} aria-hidden="true" />
                    Share Link
                  </button>
                  <button
                    type="button"
                    aria-label="Delete dashboard"
                    onClick={() => void handleDelete(activeDash.id)}
                    className="btn-secondary px-3"
                  >
                    <Trash size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {shareUrl && (
                <div className="studio-surface flex flex-wrap items-center justify-between gap-3 p-4" style={{ borderColor: "var(--brand-teal)" }}>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold">Pinned Read-Only Client Share URL</p>
                    <p className="truncate font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                      {shareUrl}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void navigator.clipboard.writeText(shareUrl)}
                    className="btn-secondary text-xs"
                  >
                    <Copy size={14} aria-hidden="true" />
                    Copy URL
                  </button>
                </div>
              )}

              {/* Declarative json-render widget list */}
              {activeDash.spec.widgets.map((widget) => (
                <div key={widget.id} className="studio-surface p-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-display text-base font-medium">{widget.title}</h3>
                    <button
                      type="button"
                      onClick={() =>
                        setInspectWidgetId((prev) => (prev === widget.id ? null : widget.id))
                      }
                      className="btn-secondary min-h-[36px] px-2.5 text-xs"
                    >
                      <Code size={14} aria-hidden="true" />
                      Inspect Query
                    </button>
                  </div>

                  {inspectWidgetId === widget.id && (
                    <pre className="studio-sunken mt-3 overflow-x-auto p-3 font-mono-num text-xs">
                      {JSON.stringify({ semanticSpec: widget, attributionWindow: activeDash.spec.attributionWindow }, null, 2)}
                    </pre>
                  )}

                  {widget.type === "kpi_strip" && (
                    <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-5">
                      {widget.metrics.map((m) => {
                        const labelMap: Record<string, string> = {
                          spend: "Spend",
                          revenue: "Revenue",
                          blendedMer: "Blended MER",
                          cpa: "CPA",
                          roas: "ROAS",
                          ctr: "CTR",
                          conversions: "Conversions",
                        };
                        return (
                          <div key={m} className="studio-sunken p-3">
                            <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>{labelMap[m] || m}</p>
                            <p className="mt-1 font-mono-num text-lg font-semibold">
                              {m === "spend" || m === "revenue" || m === "cpa"
                                ? formatMoney(slice.totals[m] || 0, slice.currency)
                                : m === "roas" || m === "blendedMer"
                                  ? `${slice.totals[m] || 0}x`
                                  : `${slice.totals[m] || 0}`}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {widget.type === "trend_chart" && (
                    <div className="mt-4 h-64 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        {widget.chartKind === "bar" ? (
                          <BarChart
                            data={slice.trend.map((r) => ({
                              date: r.label,
                              primary: r.metrics[widget.primaryMetric] || 0,
                              secondary: widget.secondaryMetric ? r.metrics[widget.secondaryMetric] || 0 : undefined,
                            }))}
                          >
                            <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" />
                            <XAxis dataKey="date" tick={{ fill: "var(--ink-secondary)", fontSize: 12 }} />
                            <YAxis tick={{ fill: "var(--ink-secondary)", fontSize: 12 }} />
                            <Tooltip content={<StudioChartTooltip currency={slice.currency} />} />
                            <Bar isAnimationActive={false} name={widget.primaryMetric} dataKey="primary" fill="var(--chart-1)" />
                            {widget.secondaryMetric && <Bar isAnimationActive={false} name={widget.secondaryMetric} dataKey="secondary" fill="var(--chart-2)" />}
                          </BarChart>
                        ) : widget.chartKind === "line" ? (
                          <LineChart
                            data={slice.trend.map((r) => ({
                              date: r.label,
                              primary: r.metrics[widget.primaryMetric] || 0,
                              secondary: widget.secondaryMetric ? r.metrics[widget.secondaryMetric] || 0 : undefined,
                            }))}
                          >
                            <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" />
                            <XAxis dataKey="date" tick={{ fill: "var(--ink-secondary)", fontSize: 12 }} />
                            <YAxis tick={{ fill: "var(--ink-secondary)", fontSize: 12 }} />
                            <Tooltip content={<StudioChartTooltip currency={slice.currency} />} />
                            <Line isAnimationActive={false} name={widget.primaryMetric} type="monotone" dataKey="primary" stroke="var(--chart-1)" strokeWidth={2} />
                            {widget.secondaryMetric && (
                              <Line isAnimationActive={false} name={widget.secondaryMetric} type="monotone" dataKey="secondary" stroke="var(--chart-2)" strokeWidth={2} />
                            )}
                          </LineChart>
                        ) : (
                          <AreaChart
                            data={slice.trend.map((r) => ({
                              date: r.label,
                              primary: r.metrics[widget.primaryMetric] || 0,
                              secondary: widget.secondaryMetric ? r.metrics[widget.secondaryMetric] || 0 : undefined,
                            }))}
                          >
                            <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" />
                            <XAxis dataKey="date" tick={{ fill: "var(--ink-secondary)", fontSize: 12 }} />
                            <YAxis tick={{ fill: "var(--ink-secondary)", fontSize: 12 }} />
                            <Tooltip content={<StudioChartTooltip currency={slice.currency} />} />
                            <Area isAnimationActive={false} name={widget.primaryMetric} type="monotone" dataKey="primary" stroke="var(--chart-1)" fill="var(--brand-teal-tint)" />
                            {widget.secondaryMetric && (
                              <Area isAnimationActive={false} name={widget.secondaryMetric} type="monotone" dataKey="secondary" stroke="var(--chart-2)" fill="var(--accent-orange-tint)" />
                            )}
                          </AreaChart>
                        )}
                      </ResponsiveContainer>
                    </div>
                  )}

                  {widget.type === "campaign_table" && (
                    <div className="mt-4 overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr style={{ backgroundColor: "var(--bg-sunken)", color: "var(--ink-secondary)" }}>
                            <th className="px-3 py-2">Campaign</th>
                            <th className="px-3 py-2 text-right">Spend</th>
                            <th className="px-3 py-2 text-right">Impr.</th>
                            <th className="px-3 py-2 text-right">Clicks</th>
                            <th className="px-3 py-2 text-right">Conv.</th>
                            <th className="px-3 py-2 text-right">ROAS</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(slice.byCampaign || []).slice(0, widget.limit || 25).map((row) => (
                            <tr key={row.key} className="border-t" style={{ borderColor: "var(--border-subtle)" }}>
                              <td className="max-w-xs truncate px-3 py-2 font-medium" title={row.label}>
                                {row.label}
                              </td>
                              <td className="px-3 py-2 text-right font-mono-num">
                                {formatMoney(row.metrics.spend || 0, row.currency || slice.currency)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono-num">
                                {formatNumber(row.metrics.impressions || 0)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono-num">
                                {formatNumber(row.metrics.clicks || 0)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono-num">
                                {formatNumber(row.metrics.conversions || 0)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono-num">{row.metrics.roas || 0}x</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {widget.type === "channel_table" && (
                    <div className="mt-4 overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr style={{ backgroundColor: "var(--bg-sunken)", color: "var(--ink-secondary)" }}>
                            <th className="px-3 py-2">Channel</th>
                            <th className="px-3 py-2 text-right">Spend</th>
                            <th className="px-3 py-2 text-right">Revenue</th>
                            <th className="px-3 py-2 text-right">ROAS</th>
                          </tr>
                        </thead>
                        <tbody>
                          {slice.byChannel.map((row) => (
                            <tr key={row.key} className="border-t" style={{ borderColor: "var(--border-subtle)" }}>
                              <td className="px-3 py-2 font-medium">{row.label}</td>
                              <td className="px-3 py-2 text-right font-mono-num">
                                {formatMoney(row.metrics.spend || 0, slice.currency)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono-num">
                                {formatMoney(row.metrics.revenue || 0, slice.currency)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono-num">{row.metrics.roas || 0}x</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {widget.type === "creative_strip" && (
                    <div className="mt-4">
                      {creatives.length === 0 ? (
                        <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                          Upload images or video in Creative Studio to populate this live visual strip.
                        </p>
                      ) : (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                          {creatives.slice(0, widget.limit || 4).map((c) => {
                            const mediaSrc = c.r2MediaKey
                              ? `/api/w/${workspace.id}/media/${encodeURIComponent(c.r2MediaKey)}`
                              : c.thumbnailUrl;
                            return (
                              <div key={c.id} className="studio-sunken overflow-hidden rounded-lg">
                                <div className="aspect-[16/10] w-full overflow-hidden bg-black/5">
                                  {mediaSrc && c.mediaType === "video" ? (
                                    <video
                                      src={mediaSrc}
                                      width={320}
                                      height={200}
                                      muted
                                      playsInline
                                      preload="metadata"
                                      className="h-full w-full object-cover"
                                    />
                                  ) : mediaSrc ? (
                                    <img
                                      src={mediaSrc}
                                      alt={c.title || "Creative thumbnail"}
                                      width={320}
                                      height={200}
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    <div className="flex h-full items-center justify-center font-mono-num text-xs uppercase" style={{ color: "var(--ink-secondary)" }}>
                                      {c.mediaType}
                                    </div>
                                  )}
                                </div>
                                <div className="p-2.5">
                                  <p className="truncate text-xs font-semibold">{c.title || c.id}</p>
                                  <p className="mt-0.5 font-mono-num text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                                    {c.channel.replace("_", " ")} · {c.roas}x ROAS
                                  </p>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {widget.type === "audience_breakdown" && (
                    <p className="mt-3 text-xs" style={{ color: "var(--ink-secondary)" }}>
                      Live semantic binding ready (audience breakdown). Open the Audiences tab for demographic and placement pivots.
                    </p>
                  )}
                </div>
              ))}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
