import { Buildings, CaretDown, CaretRight, Check, PencilSimple, Plus, Trash, X } from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  BRAND_COLORS,
  type Brand,
  type BrandColor,
  type BrandSuggestion,
  type BrandWorkspaceRequest,
  type BrandWorkspaceResponse,
} from "../../../core/brand-types.ts";
import { ApiError, apiFetch } from "../../lib/api.ts";
import { BRAND_COLOR_LABEL } from "../../lib/brands.ts";
import { BrandDot } from "../BrandDot.tsx";
import { channelLabel } from "../report/format.ts";
import { Modal } from "../report/ui.tsx";

export interface BrandConnection {
  id: string;
  channel: string;
  account_id: string;
  account_name: string;
  brandId?: string | null;
  brandName?: string | null;
  parentName?: string | null;
}

const CONFIDENCE_TEXT: Record<BrandSuggestion["confidence"], { label: string; tone: string }> = {
  high: { label: "Strong match", tone: "var(--status-positive)" },
  medium: { label: "Possible match", tone: "var(--status-warning)" },
  single: { label: "No match", tone: "var(--ink-secondary)" },
};

export function BrandsPanel({
  workspaceId,
  workspaceName,
  role,
  connections,
  onChanged,
  refreshWorkspaces,
}: {
  workspaceId: string;
  workspaceName: string;
  role: "owner" | "admin" | "editor" | "viewer";
  connections: BrandConnection[];
  onChanged: () => Promise<void> | void;
  refreshWorkspaces: () => Promise<void> | void;
}) {
  const canEdit = role !== "viewer";
  const isAdmin = role === "owner" || role === "admin";
  const [brands, setBrands] = useState<Brand[]>([]);
  const [suggestions, setSuggestions] = useState<BrandSuggestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [workspaceFor, setWorkspaceFor] = useState<Brand | null>(null);
  const [newName, setNewName] = useState("");

  const connById = useMemo(() => new Map(connections.map((c) => [c.id, c])), [connections]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [b, s] = await Promise.all([
        apiFetch<{ brands: Brand[]; unassignedConnectionIds: string[] }>(`/api/w/${workspaceId}/brands`),
        apiFetch<{ suggestions: BrandSuggestion[] }>(`/api/w/${workspaceId}/brands/suggestions`).catch(() => ({ suggestions: [] })),
      ]);
      setBrands(b.brands);
      setSuggestions(s.suggestions);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load brands");
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (msg: string, fn: () => Promise<unknown>) => {
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(msg);
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That did not work. Try again.");
    }
  };

  const applyGroups = (groups: Array<{ name: string; connectionIds: string[]; brandId?: string | null }>, msg: string) =>
    act(msg, () =>
      apiFetch(`/api/w/${workspaceId}/brands/suggestions/apply`, { method: "POST", body: JSON.stringify({ groups }) }),
    );

  const assign = (connectionIds: string[], brandId: string | null, msg: string) =>
    act(msg, () =>
      apiFetch(`/api/w/${workspaceId}/brands/assign`, { method: "POST", body: JSON.stringify({ connectionIds, brandId }) }),
    );

  const unassigned = connections.filter((c) => !c.brandId);

  return (
    <div className="space-y-6">
      <section className="studio-surface p-5">
        <h2 className="font-display text-lg font-medium">Brands</h2>
        <p className="mt-1 max-w-3xl text-sm" style={{ color: "var(--ink-secondary)" }}>
          A brand groups the ad accounts, pages, GA4 properties and channels that belong to one business. Pick a
          brand on the Overview to see only its numbers, or give a brand its own workspace.
        </p>
        <p className="mt-2 text-xs font-mono-num" style={{ color: "var(--ink-secondary)" }}>
          {brands.length} brand{brands.length === 1 ? "" : "s"} · {connections.length - unassigned.length} of {connections.length} accounts
          assigned
        </p>
        {canEdit && (
          <form
            className="mt-3 flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const name = newName.trim();
              if (!name) return;
              void act(`Created ${name}`, () =>
                apiFetch(`/api/w/${workspaceId}/brands`, { method: "POST", body: JSON.stringify({ name }) }),
              ).then(() => setNewName(""));
            }}
          >
            <label className="flex flex-col gap-1 text-xs font-semibold">
              New brand name
              <input value={newName} onChange={(e) => setNewName(e.target.value)} className="studio-input w-64 text-sm" maxLength={80} />
            </label>
            <button type="submit" className="btn-secondary text-sm" disabled={!newName.trim()}>
              <Plus size={14} aria-hidden="true" /> Add brand
            </button>
          </form>
        )}
      </section>

      {(notice || error) && (
        <div
          role={error ? "alert" : "status"}
          className="studio-surface p-3.5 text-sm font-medium"
          style={{ color: error ? "var(--status-danger)" : "var(--status-positive)" }}
        >
          {error || notice}
        </div>
      )}

      {loading ? (
        <p role="status" className="text-sm" style={{ color: "var(--ink-secondary)" }}>
          Loading brands...
        </p>
      ) : (
        <>
          {canEdit && suggestions.length > 0 && (
            <SuggestionsPanel
              suggestions={suggestions}
              brands={brands}
              connById={connById}
              onApply={applyGroups}
            />
          )}

          <section aria-label="Your brands" className="space-y-3">
            {brands.length === 0 ? (
              <p className="studio-surface p-5 text-sm" style={{ color: "var(--ink-secondary)" }}>
                No brands yet. Accept the suggestions above or add one by name.
              </p>
            ) : (
              [...brands]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((b) => (
                  <BrandCard
                    key={b.id}
                    brand={b}
                    brands={brands}
                    connections={connections}
                    connById={connById}
                    canEdit={canEdit}
                    isAdmin={isAdmin}
                    onRename={(name) =>
                      act(`Renamed to ${name}`, () =>
                        apiFetch(`/api/w/${workspaceId}/brands/${b.id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
                      )
                    }
                    onColor={(color) =>
                      act(`Color updated for ${b.name}`, () =>
                        apiFetch(`/api/w/${workspaceId}/brands/${b.id}`, { method: "PATCH", body: JSON.stringify({ color }) }),
                      )
                    }
                    onDelete={() =>
                      act(`Deleted ${b.name}. Its accounts now have no brand.`, () =>
                        apiFetch(`/api/w/${workspaceId}/brands/${b.id}`, { method: "DELETE" }),
                      )
                    }
                    onAssign={(ids) => assign(ids, b.id, `Added ${ids.length} account${ids.length === 1 ? "" : "s"} to ${b.name}`)}
                    onUnassign={(id) => assign([id], null, "Removed from brand")}
                    onOwnWorkspace={() => setWorkspaceFor(b)}
                  />
                ))
            )}
          </section>
        </>
      )}

      <BrandWorkspaceDialog
        brand={workspaceFor}
        workspaceId={workspaceId}
        workspaceName={workspaceName}
        accountName={(id) => connById.get(id)?.account_name ?? "Account"}
        onClose={() => setWorkspaceFor(null)}
        onDone={async () => {
          await Promise.all([refreshWorkspaces(), load(), onChanged()]);
        }}
      />
    </div>
  );
}

function SuggestionsPanel({
  suggestions,
  brands,
  connById,
  onApply,
}: {
  suggestions: BrandSuggestion[];
  brands: Brand[];
  connById: Map<string, BrandConnection>;
  onApply: (groups: Array<{ name: string; connectionIds: string[]; brandId?: string | null }>, msg: string) => Promise<void>;
}) {
  // Local edits: renamed groups, removed accounts, dismissed cards.
  const [names, setNames] = useState<Record<string, string>>({});
  const [removed, setRemoved] = useState<Record<string, string[]>>({});
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [singlesOpen, setSinglesOpen] = useState(false);

  const live = suggestions.filter((s) => !dismissed.includes(s.key));
  const groups = live.filter((s) => s.confidence !== "single");
  const singles = live.filter((s) => s.confidence === "single");
  const idsOf = (s: BrandSuggestion) => s.connectionIds.filter((id) => !(removed[s.key] ?? []).includes(id));
  const nameOf = (s: BrandSuggestion) => (names[s.key] ?? s.name).trim();
  const toGroup = (s: BrandSuggestion) => ({ name: nameOf(s), connectionIds: idsOf(s), brandId: s.existingBrandId });
  const high = groups.filter((s) => s.confidence === "high" && idsOf(s).length > 0 && nameOf(s));
  const brandName = (id: string | null) => brands.find((b) => b.id === id)?.name;

  if (live.length === 0) return null;

  return (
    <section className="studio-surface p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-base font-medium">Suggested brands</h3>
          <p className="mt-1 text-xs" style={{ color: "var(--ink-secondary)" }}>
            Grouped by matching account names and shared parent accounts (GA4 account, Meta business). Check each
            group before you accept it.
          </p>
        </div>
        {high.length > 0 && (
          <button
            type="button"
            className="btn-teal text-sm"
            onClick={() =>
              void onApply(high.map(toGroup), `Created or updated ${high.length} brand${high.length === 1 ? "" : "s"}`)
            }
          >
            <Check size={14} aria-hidden="true" /> Accept all strong matches ({high.length})
          </button>
        )}
      </div>

      {groups.length > 0 && (
        <ul className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
          {groups.map((s) => {
            const ids = idsOf(s);
            const conf = CONFIDENCE_TEXT[s.confidence];
            const existing = brandName(s.existingBrandId);
            return (
              <li key={s.key} className="studio-sunken flex flex-col gap-2 rounded-lg p-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="min-w-0 flex-1">
                    <span className="sr-only">Brand name</span>
                    <input
                      value={names[s.key] ?? s.name}
                      onChange={(e) => setNames((n) => ({ ...n, [s.key]: e.target.value }))}
                      className="studio-input py-1 text-sm font-semibold"
                      maxLength={80}
                    />
                  </label>
                  <span className="text-xs font-semibold" style={{ color: conf.tone }}>
                    {conf.label}
                  </span>
                </div>
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                  {s.reason}
                  {existing ? ` Adds to your existing brand ${existing}.` : ""}
                </p>
                <ul className="flex flex-wrap gap-1.5">
                  {ids.map((id) => {
                    const c = connById.get(id);
                    return (
                      <li
                        key={id}
                        className="inline-flex items-center gap-1 rounded-md border pl-2 text-xs"
                        style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-surface)" }}
                      >
                        <span className="py-1">
                          {c?.account_name ?? id}
                          <span style={{ color: "var(--ink-secondary)" }}> · {c ? channelLabel(c.channel) : ""}</span>
                        </span>
                        <button
                          type="button"
                          aria-label={`Leave ${c?.account_name ?? id} out of this group`}
                          onClick={() => setRemoved((r) => ({ ...r, [s.key]: [...(r[s.key] ?? []), id] }))}
                          className="inline-flex h-[36px] w-[36px] items-center justify-center"
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                  {ids.length === 0 && (
                    <li className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                      Every account was removed from this group.
                    </li>
                  )}
                </ul>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn-teal text-xs"
                    disabled={ids.length === 0 || !nameOf(s)}
                    onClick={() => void onApply([toGroup(s)], `${existing ? "Updated" : "Created"} ${nameOf(s)}`)}
                  >
                    <Check size={14} aria-hidden="true" /> {existing ? `Add to ${existing}` : "Accept"}
                  </button>
                  <button type="button" className="btn-secondary text-xs" onClick={() => setDismissed((d) => [...d, s.key])}>
                    Dismiss
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {singles.length > 0 && (
        <div className="mt-4 rounded-lg border" style={{ borderColor: "var(--border-subtle)" }}>
          <button
            type="button"
            aria-expanded={singlesOpen}
            onClick={() => setSinglesOpen((v) => !v)}
            className="flex min-h-[44px] w-full items-center gap-2 px-3 text-left text-sm font-semibold"
          >
            {singlesOpen ? <CaretDown size={14} aria-hidden="true" /> : <CaretRight size={14} aria-hidden="true" />}
            Accounts with no match ({singles.length})
          </button>
          {singlesOpen && (
            <div className="space-y-2 px-3 pb-3">
              <button
                type="button"
                className="btn-secondary text-xs"
                onClick={() =>
                  void onApply(
                    singles.filter((s) => nameOf(s) && idsOf(s).length > 0).map(toGroup),
                    `Created ${singles.length} single-account brand${singles.length === 1 ? "" : "s"}`,
                  )
                }
              >
                Make each its own brand
              </button>
              <ul className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
                {singles.map((s) => {
                  const c = connById.get(s.connectionIds[0] ?? "");
                  return (
                    <li key={s.key} className="flex flex-wrap items-center gap-2 py-2 text-xs">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">{c?.account_name ?? s.name}</span>
                        <span style={{ color: "var(--ink-secondary)" }}>
                          {c ? channelLabel(c.channel) : ""}
                          {c?.parentName ? ` · ${c.parentName}` : ""}
                        </span>
                      </span>
                      <label>
                        <span className="sr-only">Brand name for {c?.account_name ?? s.name}</span>
                        <input
                          value={names[s.key] ?? s.name}
                          onChange={(e) => setNames((n) => ({ ...n, [s.key]: e.target.value }))}
                          className="studio-input w-44 py-1 text-xs"
                          maxLength={80}
                        />
                      </label>
                      <button
                        type="button"
                        className="btn-secondary text-xs"
                        disabled={!nameOf(s)}
                        onClick={() => void onApply([toGroup(s)], `Created ${nameOf(s)}`)}
                      >
                        Create brand
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function BrandCard({
  brand,
  brands,
  connections,
  connById,
  canEdit,
  isAdmin,
  onRename,
  onColor,
  onDelete,
  onAssign,
  onUnassign,
  onOwnWorkspace,
}: {
  brand: Brand;
  brands: Brand[];
  connections: BrandConnection[];
  connById: Map<string, BrandConnection>;
  canEdit: boolean;
  isAdmin: boolean;
  onRename: (name: string) => Promise<void>;
  onColor: (color: BrandColor) => Promise<void>;
  onDelete: () => Promise<void>;
  onAssign: (ids: string[]) => Promise<void>;
  onUnassign: (id: string) => Promise<void>;
  onOwnWorkspace: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(brand.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [adding, setAdding] = useState(false);
  const [pick, setPick] = useState<string[]>([]);
  const [q, setQ] = useState("");

  const members = brand.connectionIds.map((id) => connById.get(id)).filter((c): c is BrandConnection => Boolean(c));
  const brandNameById = new Map(brands.map((b) => [b.id, b.name]));
  const needle = q.trim().toLowerCase();
  const candidates = connections
    .filter((c) => c.brandId !== brand.id)
    .filter((c) => !needle || `${c.account_name} ${c.account_id} ${c.parentName ?? ""}`.toLowerCase().includes(needle))
    .sort((a, b) => Number(Boolean(a.brandId)) - Number(Boolean(b.brandId)) || a.account_name.localeCompare(b.account_name));

  return (
    <article className="studio-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <BrandDot color={brand.color} size={12} />
          {editing ? (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                void onRename(name.trim()).then(() => setEditing(false));
              }}
            >
              <label>
                <span className="sr-only">Brand name</span>
                <input value={name} onChange={(e) => setName(e.target.value)} className="studio-input py-1 text-sm" maxLength={80} autoFocus />
              </label>
              <button type="submit" className="btn-teal text-xs">
                Save
              </button>
              <button
                type="button"
                className="btn-secondary text-xs"
                onClick={() => {
                  setName(brand.name);
                  setEditing(false);
                }}
              >
                Cancel
              </button>
            </form>
          ) : (
            <h3 className="truncate font-display text-base font-medium">{brand.name}</h3>
          )}
          <span className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
            {members.length} account{members.length === 1 ? "" : "s"}
            {brand.channels.length > 0 ? ` · ${brand.channels.map(channelLabel).join(", ")}` : ""}
          </span>
        </div>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            {!editing && (
              <button type="button" className="btn-secondary text-xs" onClick={() => setEditing(true)}>
                <PencilSimple size={14} aria-hidden="true" /> Rename
              </button>
            )}
            <label className="flex items-center gap-1.5 text-xs">
              <span className="sr-only">Color for {brand.name}</span>
              <select
                value={brand.color}
                onChange={(e) => void onColor(e.target.value as BrandColor)}
                className="studio-input w-auto py-1 text-xs"
              >
                {BRAND_COLORS.map((c) => (
                  <option key={c} value={c}>
                    {BRAND_COLOR_LABEL[c]}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn-secondary text-xs" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
              <Plus size={14} aria-hidden="true" /> Add accounts
            </button>
            {isAdmin && (
              <button type="button" className="btn-secondary text-xs" onClick={onOwnWorkspace} disabled={members.length === 0}>
                <Buildings size={14} aria-hidden="true" /> Give it its own workspace
              </button>
            )}
            {confirmDelete ? (
              <span className="flex items-center gap-2 text-xs">
                Delete {brand.name}?
                <button type="button" className="btn-secondary text-xs" style={{ color: "var(--status-danger)" }} onClick={() => void onDelete()}>
                  Yes, delete
                </button>
                <button type="button" className="btn-secondary text-xs" onClick={() => setConfirmDelete(false)}>
                  Keep
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="btn-secondary px-2.5"
                aria-label={`Delete ${brand.name}`}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>

      {adding && canEdit && (
        <div className="studio-sunken mt-3 rounded-lg p-3">
          <label className="block text-xs font-semibold">
            Find accounts to add to {brand.name}
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, ID or parent account" className="studio-input mt-1 py-1 text-xs" />
          </label>
          <ul className="mt-2 max-h-56 overflow-y-auto">
            {candidates.map((c) => (
              <li key={c.id}>
                <label className="flex min-h-[44px] items-center gap-2 border-t px-1 text-xs" style={{ borderColor: "var(--border-subtle)" }}>
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={pick.includes(c.id)}
                    onChange={() => setPick((p) => (p.includes(c.id) ? p.filter((x) => x !== c.id) : [...p, c.id]))}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-semibold">{c.account_name}</span>
                    <span style={{ color: "var(--ink-secondary)" }}>
                      {" "}· {channelLabel(c.channel)}
                      {c.brandId ? ` · now in ${brandNameById.get(c.brandId) ?? c.brandName ?? "another brand"}` : " · no brand"}
                    </span>
                  </span>
                </label>
              </li>
            ))}
            {candidates.length === 0 && (
              <li className="py-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
                No other accounts match.
              </li>
            )}
          </ul>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="btn-teal text-xs"
              disabled={pick.length === 0}
              onClick={() =>
                void onAssign(pick).then(() => {
                  setPick([]);
                  setAdding(false);
                })
              }
            >
              Add {pick.length > 0 ? pick.length : ""} to {brand.name}
            </button>
            <button type="button" className="btn-secondary text-xs" onClick={() => setAdding(false)}>
              Close
            </button>
          </div>
        </div>
      )}

      {members.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {members.map((c) => (
            <li
              key={c.id}
              className="inline-flex items-center gap-1 rounded-md border pl-2 text-xs"
              style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-sunken)" }}
            >
              <span className="py-1.5">
                {c.account_name}
                <span style={{ color: "var(--ink-secondary)" }}>
                  {" "}· {channelLabel(c.channel)}
                  {c.parentName ? ` · ${c.parentName}` : ""}
                </span>
              </span>
              {canEdit && (
                <button
                  type="button"
                  aria-label={`Remove ${c.account_name} from ${brand.name}`}
                  onClick={() => void onUnassign(c.id)}
                  className="inline-flex h-[36px] w-[36px] items-center justify-center"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
          No accounts in this brand yet.
        </p>
      )}
    </article>
  );
}

function BrandWorkspaceDialog({
  brand,
  workspaceId,
  workspaceName,
  accountName,
  onClose,
  onDone,
}: {
  brand: Brand | null;
  workspaceId: string;
  workspaceName: string;
  accountName: (connectionId: string) => string;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [mode, setMode] = useState<BrandWorkspaceRequest["mode"]>("copy");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BrandWorkspaceResponse | null>(null);

  useEffect(() => {
    if (brand) {
      setName(brand.name);
      setMode("copy");
      setError(null);
      setResult(null);
    }
  }, [brand]);

  if (!brand) return <Modal open={false} title="" onClose={onClose}>{null}</Modal>;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const body: BrandWorkspaceRequest = { name: name.trim() || brand.name, mode };
      const res = await apiFetch<BrandWorkspaceResponse>(`/api/w/${workspaceId}/brands/${brand.id}/workspace`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setResult(res);
      await onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create the workspace. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={Boolean(brand)} title={`Give ${brand.name} its own workspace`} onClose={onClose}>
      {result ? (
        <div className="space-y-3 text-sm">
          <p role="status" className="font-semibold" style={{ color: "var(--status-positive)" }}>
            {result.workspaceName} is ready.
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              {result.copiedConnections} account{result.copiedConnections === 1 ? "" : "s"} {mode === "move" ? "moved" : "copied"}.
            </li>
            {result.syncRunIds.length > 0 && (
              <li>
                The last 365 days are syncing now for {result.syncRunIds.length} account{result.syncRunIds.length === 1 ? "" : "s"}.
                Numbers fill in month by month.
              </li>
            )}
            {result.skippedConnections.length > 0 && (
              <li>
                {result.skippedConnections.length} skipped:
                <ul className="mt-1 list-disc pl-5 text-xs" style={{ color: "var(--ink-secondary)" }}>
                  {result.skippedConnections.map((s) => (
                    <li key={s.connectionId}>
                      {accountName(s.connectionId)}: {s.reason}
                    </li>
                  ))}
                </ul>
              </li>
            )}
          </ul>
          <div className="flex flex-wrap gap-2 pt-1">
            <button type="button" className="btn-teal text-sm" onClick={() => navigate(`/w/${result.workspaceId}`)}>
              Open {result.workspaceName}
            </button>
            <button type="button" className="btn-secondary text-sm" onClick={onClose}>
              Stay here
            </button>
          </div>
        </div>
      ) : (
        <form
          className="space-y-4 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <p style={{ color: "var(--ink-secondary)" }}>
            Creates a new workspace with the {brand.connectionIds.length} account{brand.connectionIds.length === 1 ? "" : "s"} in{" "}
            {brand.name}, then pulls their last 365 days. You become its owner. Team members are not copied; invite
            them from the new workspace.
          </p>
          <label className="block text-xs font-semibold">
            Workspace name
            <input value={name} onChange={(e) => setName(e.target.value)} className="studio-input mt-1 text-sm" maxLength={80} required />
          </label>
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold">What happens in {workspaceName}</legend>
            <label className="studio-sunken flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-lg p-3">
              <input type="radio" name="bw-mode" checked={mode === "copy"} onChange={() => setMode("copy")} className="mt-0.5 h-4 w-4" />
              <span>
                <span className="block font-semibold">Copy</span>
                <span className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                  {workspaceName} keeps these accounts too, so you can still see everything in one place.
                </span>
              </span>
            </label>
            <label className="studio-sunken flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-lg p-3">
              <input type="radio" name="bw-mode" checked={mode === "move"} onChange={() => setMode("move")} className="mt-0.5 h-4 w-4" />
              <span>
                <span className="block font-semibold">Move</span>
                <span className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                  Takes these accounts out of {workspaceName}. Pick this when the brand should only live in its own workspace.
                </span>
              </span>
            </label>
          </fieldset>
          {error && (
            <p role="alert" className="text-sm" style={{ color: "var(--status-danger)" }}>
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn-teal text-sm" disabled={busy || !name.trim()}>
              {busy ? "Creating..." : mode === "move" ? "Create and move" : "Create and copy"}
            </button>
            <button type="button" className="btn-secondary text-sm" onClick={onClose}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
