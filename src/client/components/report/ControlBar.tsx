import { ArrowClockwise, CaretDown, FilePdf, MagnifyingGlass, WarningCircle } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { AccountOption, CampaignOption, ReportPreset, ReportResponse } from "../../../core/report-types.ts";
import { channelLabel, isPaidChannel, isSocialChannel, isWebChannel, money, rangeLabel, relativeTime } from "./format.ts";
import { PRESETS, type ReportState } from "./useReportState.ts";

const STALE_MS = 36 * 3600 * 1000;

export function ControlBar({
  state,
  report,
  workspaceId,
  syncing,
  onSync,
}: {
  state: ReportState;
  report: ReportResponse | null;
  workspaceId: string;
  syncing: boolean;
  onSync: () => void;
}) {
  const { query, preset } = state;
  const [from, setFrom] = useState(query.startDate);
  const [to, setTo] = useState(query.endDate);
  useEffect(() => {
    setFrom(query.startDate);
    setTo(query.endDate);
  }, [query.startDate, query.endDate]);

  const accounts = report?.options.accounts ?? [];
  const campaigns = report?.options.campaigns ?? [];

  return (
    <div className="no-print space-y-3">
      <div className="studio-surface flex flex-col gap-3 p-3 sm:p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <div role="group" aria-label="Date range" className="studio-sunken inline-flex flex-wrap gap-0.5 p-0.5">
            {PRESETS.map((p) => {
              const active = preset === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => state.setPreset(p.id)}
                  className="min-h-[40px] min-w-[44px] rounded-md px-2.5 text-xs font-semibold"
                  style={{
                    backgroundColor: active ? "var(--bg-surface)" : "transparent",
                    color: active ? "var(--brand-teal)" : "var(--ink-secondary)",
                    boxShadow: active ? "0 0 0 1px var(--border-subtle)" : undefined,
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
          <form
            className="flex flex-wrap items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              state.setCustomRange(from, to);
            }}
          >
            <label className="sr-only" htmlFor="rep-from">
              From
            </label>
            <input
              id="rep-from"
              type="date"
              value={from}
              max={to}
              onChange={(e) => setFrom(e.target.value)}
              className="studio-input w-auto py-1 text-xs"
            />
            <span className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              to
            </span>
            <label className="sr-only" htmlFor="rep-to">
              To
            </label>
            <input
              id="rep-to"
              type="date"
              value={to}
              min={from}
              onChange={(e) => setTo(e.target.value)}
              className="studio-input w-auto py-1 text-xs"
            />
            <button
              type="submit"
              className="btn-secondary px-3 text-xs"
              disabled={from === query.startDate && to === query.endDate}
            >
              Apply
            </button>
          </form>
          <label className="inline-flex min-h-[44px] items-center gap-2 text-xs font-semibold">
            <input
              type="checkbox"
              checked={query.compare === "previous"}
              onChange={(e) => state.setCompare(e.target.checked)}
              className="h-4 w-4 accent-[var(--brand-teal)]"
            />
            Compare to previous period
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {report && <FreshnessBadge report={report} />}
          <button type="button" onClick={() => window.print()} className="btn-secondary text-xs">
            <FilePdf size={16} aria-hidden="true" />
            Export PDF
          </button>
          {accounts.length > 0 && (
            <button type="button" disabled={syncing} onClick={onSync} className="btn-teal text-sm">
              <ArrowClockwise size={16} className={syncing ? "animate-spin" : ""} aria-hidden="true" />
              {syncing ? "Syncing..." : "Sync live data"}
            </button>
          )}
        </div>
      </div>

      {accounts.length > 0 && (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <AccountPicker
            accounts={accounts}
            selected={query.accountIds ?? []}
            onChange={state.setAccounts}
            currency={report?.currency ?? "USD"}
            workspaceId={workspaceId}
          />
          <CampaignPicker
            campaigns={campaigns}
            selected={query.campaignIds ?? []}
            onChange={state.setCampaigns}
            currency={report?.currency ?? "USD"}
          />
        </div>
      )}
    </div>
  );
}

function FreshnessBadge({ report }: { report: ReportResponse }) {
  const f = report.freshness;
  const stale = !f.oldestSyncAt || Date.now() - Date.parse(f.oldestSyncAt) > STALE_MS;
  const failed = f.failedAccounts.length;
  const color = failed > 0 ? "var(--status-danger)" : stale ? "var(--status-warning)" : "var(--status-positive)";
  const text =
    f.syncingCount > 0
      ? `Syncing ${f.syncingCount} account${f.syncingCount === 1 ? "" : "s"}`
      : f.oldestSyncAt
        ? `Updated ${relativeTime(f.oldestSyncAt)}`
        : "Not synced yet";
  const detail = [
    f.oldestSyncAt ? `Least recently synced account: ${relativeTime(f.oldestSyncAt)}.` : "",
    f.newestDataDate ? `Newest data: ${f.newestDataDate}.` : "",
    ...f.failedAccounts.map((a) => `${a.accountName}: ${a.error}`),
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span
      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold"
      style={{ borderColor: "var(--border-subtle)", color }}
      title={detail}
    >
      {failed > 0 ? (
        <WarningCircle size={14} aria-hidden="true" />
      ) : (
        <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
      )}
      {text}
      {failed > 0 && ` · ${failed} failed`}
      <span className="sr-only">{detail}</span>
    </span>
  );
}

type PortfolioTab = "all" | "paid" | "web" | "social";

function accountStat(a: AccountOption, currency: string): string {
  if (a.syncStatus === "queued" || a.syncStatus === "running") {
    return `Syncing${a.syncProgress ? ` ${a.syncProgress}` : ""}`;
  }
  if (a.lastError || a.status === "needs_reauth") return a.status === "needs_reauth" ? "Reconnect needed" : "Sync error";
  if (a.spend > 0) return money(a.spend, currency);
  if (a.lastSyncedAt) return "No spend in range";
  return a.liveSync ? "Pending sync" : "CSV upload";
}

function AccountPicker({
  accounts,
  selected,
  onChange,
  currency,
  workspaceId,
}: {
  accounts: AccountOption[];
  selected: string[];
  onChange: (ids: string[]) => void;
  currency: string;
  workspaceId: string;
}) {
  const [tab, setTab] = useState<PortfolioTab>("all");
  const [q, setQ] = useState("");
  const counts = {
    all: accounts.length,
    paid: accounts.filter((a) => isPaidChannel(a.channel)).length,
    web: accounts.filter((a) => isWebChannel(a.channel)).length,
    social: accounts.filter((a) => isSocialChannel(a.channel)).length,
  };
  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return accounts
      .filter((a) => {
        if (tab === "paid" && !isPaidChannel(a.channel)) return false;
        if (tab === "web" && !isWebChannel(a.channel)) return false;
        if (tab === "social" && !isSocialChannel(a.channel)) return false;
        if (needle && !`${a.accountName} ${a.accountId}`.toLowerCase().includes(needle)) return false;
        return true;
      })
      .sort((a, b) => b.spend - a.spend || a.accountName.localeCompare(b.accountName));
  }, [accounts, tab, q]);

  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);

  return (
    <section aria-label="Accounts" className="studio-surface p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          Accounts{" "}
          <span className="font-normal" style={{ color: "var(--ink-secondary)" }}>
            {selected.length === 0 ? "(all)" : `(${selected.length} selected)`}
          </span>
        </h2>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {selected.length > 0 && (
            <button type="button" onClick={() => onChange([])} className="min-h-[36px] font-semibold underline" style={{ color: "var(--brand-teal)" }}>
              Show all
            </button>
          )}
          <Link to={`/w/${workspaceId}/settings?tab=connections`} className="underline" style={{ color: "var(--ink-secondary)" }}>
            Connect more
          </Link>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Account type" className="flex flex-wrap gap-1">
          {(
            [
              ["all", "All"],
              ["paid", "Ad accounts"],
              ["web", "GA4"],
              ["social", "Social"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className="min-h-[36px] rounded-md px-2.5 text-xs font-semibold"
              style={{
                backgroundColor: tab === id ? "var(--brand-teal-tint)" : "transparent",
                color: tab === id ? "var(--brand-teal)" : "var(--ink-secondary)",
              }}
            >
              {label} ({counts[id]})
            </button>
          ))}
        </div>
        {accounts.length > 6 && (
          <label className="relative flex-1 sm:max-w-[14rem]">
            <span className="sr-only">Search accounts</span>
            <MagnifyingGlass size={14} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2" style={{ color: "var(--ink-secondary)" }} />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search accounts" className="studio-input py-1 pl-8 text-xs" />
          </label>
        )}
      </div>
      <ul className="mt-3 flex max-h-48 flex-wrap gap-2 overflow-y-auto pr-1">
        {visible.map((a) => {
          const active = selected.includes(a.accountId);
          const bad = Boolean(a.lastError) || a.status === "needs_reauth";
          return (
            <li key={a.connectionId}>
              <button
                type="button"
                aria-pressed={active}
                onClick={() => toggle(a.accountId)}
                title={a.lastError || `${a.accountName} (${a.accountId})`}
                className="flex min-h-[44px] flex-col items-start rounded-lg border px-3 py-1.5 text-left text-xs"
                style={{
                  borderColor: active ? "var(--brand-teal)" : bad ? "var(--status-danger)" : "var(--border-subtle)",
                  backgroundColor: active ? "var(--brand-teal-tint)" : "var(--bg-sunken)",
                }}
              >
                <span className="font-semibold">{a.accountName}</span>
                <span className="font-mono-num text-[11px]" style={{ color: bad ? "var(--status-danger)" : "var(--ink-secondary)" }}>
                  {channelLabel(a.channel)} · {accountStat(a, currency)}
                </span>
              </button>
            </li>
          );
        })}
        {visible.length === 0 && (
          <li className="text-xs" style={{ color: "var(--ink-secondary)" }}>
            No accounts match.
          </li>
        )}
      </ul>
    </section>
  );
}

function CampaignPicker({
  campaigns,
  selected,
  onChange,
  currency,
}: {
  campaigns: CampaignOption[];
  selected: string[];
  onChange: (ids: string[]) => void;
  currency: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [onlySpend, setOnlySpend] = useState(true);
  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return campaigns
      .filter((c) => (onlySpend ? c.spend > 0 || selected.includes(c.id) : true))
      .filter((c) => !needle || c.name.toLowerCase().includes(needle))
      .sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name));
  }, [campaigns, q, onlySpend, selected]);
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  const summary =
    selected.length === 0
      ? `All campaigns (${campaigns.length})`
      : selected.length === 1
        ? (campaigns.find((c) => c.id === selected[0])?.name ?? "1 campaign")
        : `${selected.length} of ${campaigns.length} campaigns`;

  return (
    <section aria-label="Campaigns" className="studio-surface p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Campaigns</h2>
        {selected.length > 0 && (
          <button type="button" onClick={() => onChange([])} className="min-h-[36px] text-xs font-semibold underline" style={{ color: "var(--brand-teal)" }}>
            Show all
          </button>
        )}
      </div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="studio-input mt-2 flex items-center justify-between gap-2 text-left text-sm"
      >
        <span className="truncate">{summary}</span>
        <CaretDown size={14} aria-hidden="true" className={open ? "rotate-180" : ""} />
      </button>
      {open && (
        <div className="mt-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative min-w-0 flex-1">
              <span className="sr-only">Search campaigns</span>
              <MagnifyingGlass size={14} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2" style={{ color: "var(--ink-secondary)" }} />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search campaigns" className="studio-input py-1 pl-8 text-xs" />
            </label>
            <label className="inline-flex min-h-[36px] items-center gap-1.5 text-xs">
              <input type="checkbox" checked={onlySpend} onChange={(e) => setOnlySpend(e.target.checked)} className="h-4 w-4" />
              With spend only
            </label>
          </div>
          <div className="mt-2 flex gap-3 text-xs">
            <button type="button" className="min-h-[36px] font-semibold underline" style={{ color: "var(--brand-teal)" }} onClick={() => onChange(visible.map((c) => c.id))}>
              Select shown ({visible.length})
            </button>
            <button type="button" className="min-h-[36px] font-semibold underline" style={{ color: "var(--ink-secondary)" }} onClick={() => onChange([])}>
              Clear
            </button>
          </div>
          <ul className="mt-1 max-h-64 overflow-y-auto">
            {visible.map((c) => (
              <li key={c.id}>
                <label className="flex min-h-[44px] items-center gap-2.5 border-t px-1 py-1.5 text-xs" style={{ borderColor: "var(--border-subtle)" }}>
                  <input type="checkbox" checked={selected.includes(c.id)} onChange={() => toggle(c.id)} className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold" title={c.name}>
                      {c.name}
                    </span>
                    <span style={{ color: "var(--ink-secondary)" }}>
                      {channelLabel(c.channel)}
                      {c.objective ? ` · ${c.objective.toLowerCase().replace(/_/g, " ")}` : ""} · {c.status.toLowerCase()}
                    </span>
                  </span>
                  <span className="font-mono-num shrink-0">{money(c.spend, currency)}</span>
                </label>
              </li>
            ))}
            {visible.length === 0 && (
              <li className="py-3 text-xs" style={{ color: "var(--ink-secondary)" }}>
                {campaigns.length === 0 ? "No campaigns in the selected accounts yet." : "No campaigns match."}
              </li>
            )}
          </ul>
        </div>
      )}
    </section>
  );
}

export function compareCaption(report: ReportResponse, preset: ReportPreset): string {
  const cur = rangeLabel(report.dateRange.startDate, report.dateRange.endDate);
  const lead =
    preset === "custom" || preset === "mtd" || preset === "ytd"
      ? `${cur} (${report.dateRange.days} days)`
      : `Last ${report.dateRange.days} days (${cur})`;
  if (!report.compareRange) return `${lead}. Comparison is off.`;
  return `${lead} compared with the ${report.compareRange.label} (${rangeLabel(report.compareRange.startDate, report.compareRange.endDate)}).`;
}
