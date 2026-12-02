import { CaretDown, CaretRight, MagnifyingGlass } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { BrandOption } from "../../../core/brand-types.ts";
import type { AccountOption } from "../../../core/report-types.ts";
import { BrandDot } from "../BrandDot.tsx";
import { channelLabel, isPaidChannel, isSocialChannel, isWebChannel, money } from "./format.ts";

type TypeTab = "all" | "paid" | "web" | "social";
type StatusFilter = "any" | "spend" | "nospend" | "attention" | "syncing";
type SortKey = "spend" | "name" | "synced" | "channel";

const ROWS_PER_GROUP = 8;
const NO_BRAND = "__none__";

function needsAttention(a: AccountOption): boolean {
  return Boolean(a.lastError) || a.status === "needs_reauth" || a.syncStatus === "failed";
}

function isSyncing(a: AccountOption): boolean {
  return a.syncStatus === "queued" || a.syncStatus === "running";
}

export function accountStat(a: AccountOption, currency: string): string {
  if (isSyncing(a)) return `Syncing${a.syncProgress ? ` ${a.syncProgress}` : ""}`;
  if (a.status === "needs_reauth") return "Reconnect needed";
  if (a.lastError) return "Sync error";
  if (a.spend > 0) return money(a.spend, currency);
  if (a.lastSyncedAt) return isPaidChannel(a.channel) ? "No spend in range" : "Synced";
  return a.liveSync ? "Pending sync" : "CSV upload";
}

function sortAccounts(list: AccountOption[], key: SortKey): AccountOption[] {
  const byName = (a: AccountOption, b: AccountOption) => a.accountName.localeCompare(b.accountName);
  return [...list].sort((a, b) => {
    if (key === "name") return byName(a, b);
    if (key === "channel") return channelLabel(a.channel).localeCompare(channelLabel(b.channel)) || byName(a, b);
    if (key === "synced") return (b.lastSyncedAt ?? "").localeCompare(a.lastSyncedAt ?? "") || byName(a, b);
    return b.spend - a.spend || byName(a, b);
  });
}

// Brands are the primary selector. Chips sorted by spend in range, then name.
export function BrandPicker({
  brands,
  accounts,
  selected,
  onChange,
  currency,
  workspaceId,
}: {
  brands: BrandOption[];
  accounts: AccountOption[];
  selected: string[];
  onChange: (ids: string[]) => void;
  currency: string;
  workspaceId: string;
}) {
  const [q, setQ] = useState("");
  const [showAll, setShowAll] = useState(false);
  const unassigned = accounts.filter((a) => !a.brandId).length;

  if (brands.length === 0) {
    return (
      <section aria-label="Brands" className="studio-surface flex flex-wrap items-center justify-between gap-2 p-3 text-xs sm:p-4">
        <p style={{ color: "var(--ink-secondary)" }}>
          {accounts.length > 6
            ? `${accounts.length} accounts and no brands yet. Group them by brand to pick a whole brand at once.`
            : "Group accounts by brand to pick a whole brand at once."}
        </p>
        <Link
          to={`/w/${workspaceId}/settings?tab=brands`}
          className="inline-flex min-h-[44px] items-center font-semibold underline"
          style={{ color: "var(--brand-teal)" }}
        >
          Set up brands
        </Link>
      </section>
    );
  }

  const needle = q.trim().toLowerCase();
  const sorted = [...brands]
    .filter((b) => !needle || b.name.toLowerCase().includes(needle))
    .sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name));
  const cap = 12;
  const visible = showAll || needle ? sorted : sorted.slice(0, cap);
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);

  return (
    <section aria-label="Brands" className="studio-surface p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          Brands{" "}
          <span className="font-normal" style={{ color: "var(--ink-secondary)" }}>
            {selected.length === 0 ? `(all ${brands.length})` : `(${selected.length} of ${brands.length} selected)`}
          </span>
        </h2>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {brands.length > cap && (
            <label className="relative">
              <span className="sr-only">Search brands</span>
              <MagnifyingGlass size={14} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2" style={{ color: "var(--ink-secondary)" }} />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search brands" className="studio-input w-44 py-1 pl-8 text-xs" />
            </label>
          )}
          <Link to={`/w/${workspaceId}/settings?tab=brands`} className="inline-flex min-h-[44px] items-center underline" style={{ color: "var(--ink-secondary)" }}>
            Manage brands
          </Link>
        </div>
      </div>
      <ul className="mt-2 flex flex-wrap gap-2">
        <li>
          <button
            type="button"
            aria-pressed={selected.length === 0}
            onClick={() => onChange([])}
            className="flex min-h-[44px] items-center rounded-lg border px-3 text-xs font-semibold"
            style={{
              borderColor: selected.length === 0 ? "var(--brand-teal)" : "var(--border-subtle)",
              backgroundColor: selected.length === 0 ? "var(--brand-teal-tint)" : "var(--bg-sunken)",
            }}
          >
            All brands
          </button>
        </li>
        {visible.map((b) => {
          const active = selected.includes(b.id);
          return (
            <li key={b.id}>
              <button
                type="button"
                aria-pressed={active}
                onClick={() => toggle(b.id)}
                className="flex min-h-[44px] items-center gap-2 rounded-lg border px-3 py-1 text-left text-xs"
                style={{
                  borderColor: active ? "var(--brand-teal)" : "var(--border-subtle)",
                  backgroundColor: active ? "var(--brand-teal-tint)" : "var(--bg-sunken)",
                }}
              >
                <BrandDot color={b.color} size={10} />
                <span>
                  <span className="block font-semibold">{b.name}</span>
                  <span className="font-mono-num text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    {b.accountIds.length} account{b.accountIds.length === 1 ? "" : "s"}
                    {b.spend > 0 ? ` · ${money(b.spend, currency)}` : ""}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
        {!needle && sorted.length > cap && (
          <li>
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="flex min-h-[44px] items-center px-2 text-xs font-semibold underline"
              style={{ color: "var(--brand-teal)" }}
            >
              {showAll ? "Show fewer" : `Show all ${sorted.length}`}
            </button>
          </li>
        )}
        {visible.length === 0 && (
          <li className="flex min-h-[44px] items-center text-xs" style={{ color: "var(--ink-secondary)" }}>
            No brands match.
          </li>
        )}
      </ul>
      {unassigned > 0 && (
        <p className="mt-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
          {unassigned} account{unassigned === 1 ? " has" : "s have"} no brand.{" "}
          <Link to={`/w/${workspaceId}/settings?tab=brands`} className="underline">
            Assign {unassigned === 1 ? "it" : "them"}
          </Link>
        </p>
      )}
    </section>
  );
}

// Accounts grouped by brand, with search, sort and status filters. Built for workspaces
// with 100+ accounts: groups collapse and each group shows 8 rows until expanded.
export function AccountPicker({
  accounts,
  brands,
  selectedBrandIds,
  selected,
  onChange,
  currency,
  workspaceId,
}: {
  accounts: AccountOption[];
  brands: BrandOption[];
  selectedBrandIds: string[];
  selected: string[];
  onChange: (ids: string[]) => void;
  currency: string;
  workspaceId: string;
}) {
  const [tab, setTab] = useState<TypeTab>("all");
  const [status, setStatus] = useState<StatusFilter>("any");
  const [sort, setSort] = useState<SortKey>("spend");
  const [q, setQ] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});

  // A brand selection scopes the account list to those brands.
  const scoped = useMemo(
    () => (selectedBrandIds.length > 0 ? accounts.filter((a) => a.brandId && selectedBrandIds.includes(a.brandId)) : accounts),
    [accounts, selectedBrandIds],
  );

  const counts = {
    all: scoped.length,
    paid: scoped.filter((a) => isPaidChannel(a.channel)).length,
    web: scoped.filter((a) => isWebChannel(a.channel)).length,
    social: scoped.filter((a) => isSocialChannel(a.channel)).length,
  };
  const attentionCount = scoped.filter(needsAttention).length;

  const needle = q.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      scoped.filter((a) => {
        if (tab === "paid" && !isPaidChannel(a.channel)) return false;
        if (tab === "web" && !isWebChannel(a.channel)) return false;
        if (tab === "social" && !isSocialChannel(a.channel)) return false;
        if (status === "spend" && !(a.spend > 0)) return false;
        if (status === "nospend" && a.spend > 0) return false;
        if (status === "attention" && !needsAttention(a)) return false;
        if (status === "syncing" && !isSyncing(a)) return false;
        if (needle) {
          const hay = `${a.accountName} ${a.accountId} ${a.brandName ?? ""} ${a.parentName ?? ""} ${channelLabel(a.channel)}`.toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      }),
    [scoped, tab, status, needle],
  );

  const hasBrands = brands.length > 0;
  const groups = useMemo(() => {
    const brandById = new Map(brands.map((b) => [b.id, b]));
    const map = new Map<string, AccountOption[]>();
    for (const a of filtered) {
      const key = hasBrands ? (a.brandId ?? NO_BRAND) : "all";
      map.set(key, [...(map.get(key) ?? []), a]);
    }
    return [...map.entries()]
      .map(([key, list]) => ({
        key,
        name: key === NO_BRAND ? "No brand" : key === "all" ? "All accounts" : (brandById.get(key)?.name ?? list[0]?.brandName ?? "Brand"),
        color: key === NO_BRAND || key === "all" ? null : (brandById.get(key)?.color ?? null),
        list: sortAccounts(list, sort),
        spend: list.reduce((s, a) => s + a.spend, 0),
      }))
      .sort((a, b) => {
        if (a.key === NO_BRAND) return 1;
        if (b.key === NO_BRAND) return -1;
        return sort === "name" ? a.name.localeCompare(b.name) : b.spend - a.spend || a.name.localeCompare(b.name);
      });
  }, [filtered, hasBrands, brands, sort]);

  // Big workspaces start with groups collapsed, except ones holding a selection.
  const manyGroups = groups.length > 4 && scoped.length > 30;
  const isCollapsed = (key: string, list: AccountOption[]) => {
    if (needle) return false;
    if (key in collapsed) return collapsed[key]!;
    return manyGroups && !list.some((a) => selected.includes(a.accountId));
  };

  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  const selectGroup = (list: AccountOption[], on: boolean) => {
    const ids = list.map((a) => a.accountId);
    onChange(on ? [...new Set([...selected, ...ids])] : selected.filter((x) => !ids.includes(x)));
  };

  return (
    <section aria-label="Accounts" className="studio-surface p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          Accounts{" "}
          <span className="font-normal" style={{ color: "var(--ink-secondary)" }}>
            {selected.length === 0 ? `(all ${scoped.length})` : `(${selected.length} of ${scoped.length} selected)`}
          </span>
        </h2>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {selected.length > 0 && (
            <button type="button" onClick={() => onChange([])} className="min-h-[44px] font-semibold underline" style={{ color: "var(--brand-teal)" }}>
              Clear selection
            </button>
          )}
          <Link to={`/w/${workspaceId}/settings?tab=connections`} className="inline-flex min-h-[44px] items-center underline" style={{ color: "var(--ink-secondary)" }}>
            Connect more
          </Link>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Account type" className="flex flex-wrap gap-1">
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
              aria-pressed={tab === id}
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
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 basis-full">
          <span className="sr-only">Search accounts</span>
          <MagnifyingGlass size={14} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2" style={{ color: "var(--ink-secondary)" }} />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name, ID, brand or parent account"
            className="studio-input py-1 pl-8 text-xs"
          />
        </label>
        <label className="flex items-center gap-1.5 text-xs">
          <span style={{ color: "var(--ink-secondary)" }}>Show</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)} className="studio-input w-auto py-1 text-xs">
            <option value="any">Any status</option>
            <option value="spend">Spent in this range</option>
            <option value="nospend">No spend in this range</option>
            <option value="attention">Needs attention ({attentionCount})</option>
            <option value="syncing">Syncing now</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-xs">
          <span style={{ color: "var(--ink-secondary)" }}>Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className="studio-input w-auto py-1 text-xs">
            <option value="spend">Spend</option>
            <option value="name">Name</option>
            <option value="synced">Last synced</option>
            <option value="channel">Channel</option>
          </select>
        </label>
      </div>

      <div className="mt-3 max-h-[26rem] space-y-2 overflow-y-auto pr-1">
        {groups.map((g) => {
          const closed = isCollapsed(g.key, g.list);
          const showAllRows = Boolean(expandedRows[g.key]) || Boolean(needle);
          const rows = showAllRows ? g.list : g.list.slice(0, ROWS_PER_GROUP);
          const groupSelected = g.list.filter((a) => selected.includes(a.accountId)).length;
          const allOn = groupSelected === g.list.length;
          const panelId = `acct-group-${g.key}`;
          return (
            <div key={g.key} className="rounded-lg border" style={{ borderColor: "var(--border-subtle)" }}>
              {hasBrands && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-2">
                  <button
                    type="button"
                    aria-expanded={!closed}
                    aria-controls={panelId}
                    onClick={() => setCollapsed((c) => ({ ...c, [g.key]: !closed }))}
                    className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 text-left text-xs"
                  >
                    {closed ? <CaretRight size={14} aria-hidden="true" /> : <CaretDown size={14} aria-hidden="true" />}
                    {g.color ? <BrandDot color={g.color} size={10} /> : null}
                    <span className="truncate font-semibold">{g.name}</span>
                    <span className="font-mono-num shrink-0" style={{ color: "var(--ink-secondary)" }}>
                      {g.list.length}
                      {groupSelected > 0 ? ` · ${groupSelected} selected` : ""}
                      {g.spend > 0 ? ` · ${money(g.spend, currency)}` : ""}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => selectGroup(g.list, !allOn)}
                    className="min-h-[44px] px-1 text-xs font-semibold underline"
                    style={{ color: "var(--brand-teal)" }}
                  >
                    {allOn ? "Clear group" : g.key === NO_BRAND ? "Select all" : "Select whole brand"}
                  </button>
                </div>
              )}
              {!closed && (
                <ul id={panelId} className="grid grid-cols-1 gap-1.5 p-2 pt-0 sm:grid-cols-2">
                  {rows.map((a) => {
                    const active = selected.includes(a.accountId);
                    const bad = needsAttention(a);
                    return (
                      <li key={a.connectionId}>
                        <button
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggle(a.accountId)}
                          title={a.lastError || `${a.accountName} (${a.accountId})`}
                          className="flex min-h-[44px] w-full flex-col items-start rounded-md border px-2.5 py-1.5 text-left text-xs"
                          style={{
                            borderColor: active ? "var(--brand-teal)" : bad ? "var(--status-danger)" : "var(--border-subtle)",
                            backgroundColor: active ? "var(--brand-teal-tint)" : "var(--bg-sunken)",
                          }}
                        >
                          <span className="w-full truncate font-semibold">{a.accountName}</span>
                          <span className="font-mono-num w-full truncate text-[11px]" style={{ color: bad ? "var(--status-danger)" : "var(--ink-secondary)" }}>
                            {channelLabel(a.channel)} · {accountStat(a, currency)}
                            {a.parentName ? ` · ${a.parentName}` : ""}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                  {g.list.length > ROWS_PER_GROUP && !needle && (
                    <li className="sm:col-span-2">
                      <button
                        type="button"
                        onClick={() => setExpandedRows((r) => ({ ...r, [g.key]: !showAllRows }))}
                        className="min-h-[44px] text-xs font-semibold underline"
                        style={{ color: "var(--brand-teal)" }}
                      >
                        {showAllRows ? "Show fewer" : `Show ${g.list.length - ROWS_PER_GROUP} more`}
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </div>
          );
        })}
        {groups.length === 0 && (
          <p className="py-3 text-xs" style={{ color: "var(--ink-secondary)" }}>
            No accounts match these filters.
          </p>
        )}
      </div>
    </section>
  );
}
