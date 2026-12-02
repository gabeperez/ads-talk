import { MagnifyingGlass } from "@phosphor-icons/react";
import { useMemo, useState, type ReactNode } from "react";
import type { Brand } from "../../../core/brand-types.ts";
import { BrandDot } from "../BrandDot.tsx";
import { channelLabel, isPaidChannel, isSocialChannel, isWebChannel } from "../report/format.ts";

export interface ListConnection {
  id: string;
  channel: string;
  status: string;
  account_id: string;
  account_name: string;
  last_synced_at: string | null;
  last_error: string | null;
  liveSync: boolean;
  latestSync: { status: string; error: string | null } | null;
  brandId?: string | null;
  brandName?: string | null;
  parentName?: string | null;
}

type TypeFilter = "all" | "paid" | "web" | "social";
type StatusFilter = "any" | "attention" | "syncing" | "ok" | "never";
type SortKey = "name" | "brand" | "channel" | "synced";

const NO_BRAND = "__none__";

function attention(c: ListConnection): boolean {
  return c.status === "needs_reauth" || c.status === "error" || c.latestSync?.status === "failed";
}
function syncing(c: ListConnection): boolean {
  return c.latestSync?.status === "queued" || c.latestSync?.status === "running";
}

// Searchable, filterable connections list with bulk brand assignment. Row actions
// (sync, reconnect, remove) come from the page so they keep using its handlers.
export function ConnectionsList({
  connections,
  brands,
  canEdit,
  renderStatus,
  renderActions,
  onAssign,
}: {
  connections: ListConnection[];
  brands: Brand[];
  canEdit: boolean;
  renderStatus: (c: ListConnection) => ReactNode;
  renderActions: (c: ListConnection) => ReactNode;
  onAssign: (connectionIds: string[], brandId: string | null) => Promise<void>;
}) {
  const [q, setQ] = useState("");
  const [type, setType] = useState<TypeFilter>("all");
  const [status, setStatus] = useState<StatusFilter>("any");
  const [brand, setBrand] = useState<string>("all");
  const [sort, setSort] = useState<SortKey>("brand");
  const [checked, setChecked] = useState<string[]>([]);
  const [target, setTarget] = useState<string>("");

  const brandById = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);
  const brandLabel = (c: ListConnection) => (c.brandId ? (brandById.get(c.brandId)?.name ?? c.brandName ?? "Brand") : null);

  const needle = q.trim().toLowerCase();
  const visible = useMemo(() => {
    const list = connections.filter((c) => {
      if (type === "paid" && !isPaidChannel(c.channel)) return false;
      if (type === "web" && !isWebChannel(c.channel)) return false;
      if (type === "social" && !isSocialChannel(c.channel)) return false;
      if (status === "attention" && !attention(c)) return false;
      if (status === "syncing" && !syncing(c)) return false;
      if (status === "ok" && (attention(c) || !c.last_synced_at)) return false;
      if (status === "never" && c.last_synced_at) return false;
      if (brand === NO_BRAND && c.brandId) return false;
      if (brand !== "all" && brand !== NO_BRAND && c.brandId !== brand) return false;
      if (needle) {
        const hay = `${c.account_name} ${c.account_id} ${c.parentName ?? ""} ${brandLabel(c) ?? ""} ${channelLabel(c.channel)}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    const byName = (a: ListConnection, b: ListConnection) => a.account_name.localeCompare(b.account_name);
    return list.sort((a, b) => {
      if (sort === "channel") return channelLabel(a.channel).localeCompare(channelLabel(b.channel)) || byName(a, b);
      if (sort === "synced") return (b.last_synced_at ?? "").localeCompare(a.last_synced_at ?? "") || byName(a, b);
      if (sort === "brand") {
        const ba = brandLabel(a);
        const bb = brandLabel(b);
        if (ba && !bb) return -1;
        if (!ba && bb) return 1;
        return (ba ?? "").localeCompare(bb ?? "") || byName(a, b);
      }
      return byName(a, b);
    });
  }, [connections, type, status, brand, needle, sort, brandById]);

  const allVisibleChecked = visible.length > 0 && visible.every((c) => checked.includes(c.id));
  const attentionCount = connections.filter(attention).length;
  const unassignedCount = connections.filter((c) => !c.brandId).length;

  return (
    <div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-[1fr_auto_auto_auto_auto]">
        <label className="relative">
          <span className="sr-only">Search connections</span>
          <MagnifyingGlass size={14} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2" style={{ color: "var(--ink-secondary)" }} />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, ID, brand or parent account" className="studio-input py-1.5 pl-8 text-xs" />
        </label>
        <Select label="Brand" value={brand} onChange={setBrand}>
          <option value="all">All brands</option>
          {[...brands]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          <option value={NO_BRAND}>No brand ({unassignedCount})</option>
        </Select>
        <Select label="Type" value={type} onChange={(v) => setType(v as TypeFilter)}>
          <option value="all">All types</option>
          <option value="paid">Ad accounts</option>
          <option value="web">GA4</option>
          <option value="social">Social</option>
        </Select>
        <Select label="Status" value={status} onChange={(v) => setStatus(v as StatusFilter)}>
          <option value="any">Any status</option>
          <option value="attention">Needs attention ({attentionCount})</option>
          <option value="syncing">Syncing now</option>
          <option value="ok">Synced, no errors</option>
          <option value="never">Never synced</option>
        </Select>
        <Select label="Sort" value={sort} onChange={(v) => setSort(v as SortKey)}>
          <option value="brand">Brand</option>
          <option value="name">Name</option>
          <option value="channel">Channel</option>
          <option value="synced">Last synced</option>
        </Select>
      </div>

      {canEdit && brands.length > 0 && (
        <div className="studio-sunken mt-3 flex flex-wrap items-center gap-2 rounded-lg p-2.5 text-xs">
          <label className="inline-flex min-h-[44px] items-center gap-2 font-semibold">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={allVisibleChecked}
              onChange={() =>
                setChecked(allVisibleChecked ? checked.filter((id) => !visible.some((c) => c.id === id)) : [...new Set([...checked, ...visible.map((c) => c.id)])])
              }
            />
            Select shown ({visible.length})
          </label>
          <span style={{ color: "var(--ink-secondary)" }}>{checked.length} selected</span>
          <label className="ml-auto flex items-center gap-1.5">
            <span className="sr-only">Brand to assign</span>
            <select value={target} onChange={(e) => setTarget(e.target.value)} className="studio-input w-auto py-1 text-xs">
              <option value="">Assign to brand...</option>
              {[...brands]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              <option value={NO_BRAND}>Remove brand</option>
            </select>
          </label>
          <button
            type="button"
            className="btn-teal text-xs"
            disabled={checked.length === 0 || !target}
            onClick={() =>
              void onAssign(checked, target === NO_BRAND ? null : target).then(() => {
                setChecked([]);
                setTarget("");
              })
            }
          >
            Apply to {checked.length || "selected"}
          </button>
        </div>
      )}

      <p className="mt-3 text-xs" style={{ color: "var(--ink-secondary)" }}>
        Showing {visible.length} of {connections.length}
      </p>
      <ul className="mt-2 space-y-2">
        {visible.map((c) => {
          const bl = brandLabel(c);
          const color = c.brandId ? brandById.get(c.brandId)?.color : null;
          return (
            <li key={c.id} className="studio-sunken flex flex-wrap items-center justify-between gap-3 p-3.5 text-sm">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                {canEdit && brands.length > 0 && (
                  <input
                    type="checkbox"
                    aria-label={`Select ${c.account_name}`}
                    className="mt-1 h-4 w-4 shrink-0"
                    checked={checked.includes(c.id)}
                    onChange={() => setChecked((x) => (x.includes(c.id) ? x.filter((y) => y !== c.id) : [...x, c.id]))}
                  />
                )}
                <div className="min-w-0">
                  <p className="font-semibold">
                    {c.account_name}{" "}
                    <span className="font-mono-num text-xs font-normal" style={{ color: "var(--ink-secondary)" }}>
                      ({channelLabel(c.channel)} · {c.account_id})
                    </span>
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    {bl ? (
                      <span className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-semibold" style={{ borderColor: "var(--border-subtle)" }}>
                        <BrandDot color={color} /> {bl}
                      </span>
                    ) : (
                      <span style={{ color: "var(--ink-secondary)" }}>No brand</span>
                    )}
                    {c.parentName && <span style={{ color: "var(--ink-secondary)" }}>Parent: {c.parentName}</span>}
                  </p>
                  <div className="mt-0.5">{renderStatus(c)}</div>
                </div>
              </div>
              <div className="flex gap-2">{renderActions(c)}</div>
            </li>
          );
        })}
        {visible.length === 0 && (
          <li className="text-sm" style={{ color: "var(--ink-secondary)" }}>
            No connections match these filters.
          </li>
        )}
      </ul>
    </div>
  );
}

function Select({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
  return (
    <label className="flex items-center gap-1.5 text-xs">
      <span style={{ color: "var(--ink-secondary)" }}>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="studio-input w-auto py-1.5 text-xs">
        {children}
      </select>
    </label>
  );
}
