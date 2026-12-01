import { FilmStrip, Flame, Tag, WarningCircle, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import type { CreativePerformanceRow } from "../../core/semantic.ts";
import type { WorkspaceOutletContext } from "../components/WorkspaceLayout.tsx";
import { apiFetch, formatMoney } from "../lib/api.ts";

export function CreativesPage() {
  const { workspace, days } = useOutletContext<WorkspaceOutletContext>();
  const [creatives, setCreatives] = useState<CreativePerformanceRow[]>([]);
  const [sourceType, setSourceType] = useState<"all" | "paid" | "organic">("all");
  const [sortBy, setSortBy] = useState<"spend" | "roas" | "cpa" | "hookRate" | "ctr" | "organicEngagementRate">("spend");
  const [tagFilter, setTagFilter] = useState("");
  const [selected, setSelected] = useState<CreativePerformanceRow | null>(null);
  const [taggingId, setTaggingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        days: String(days),
        sourceType,
        sortBy,
        ...(tagFilter.trim() ? { tag: tagFilter.trim() } : {}),
      });
      const res = await apiFetch<{ creatives: CreativePerformanceRow[] }>(
        `/api/w/${workspace.id}/creatives?${qs.toString()}`,
      );
      setCreatives(res.creatives);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [workspace.id, days, sourceType, sortBy]);

  const handleAutoTag = async (creativeId: string) => {
    setTaggingId(creativeId);
    try {
      await apiFetch(`/api/w/${workspace.id}/creatives/${creativeId}/tag`, { method: "POST" });
      await load();
    } finally {
      setTaggingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-2xl font-medium md:text-3xl">Creative Proofing Studio</h1>
          <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
            Paid and organic creatives ranked side by side with private R2 previews, content-hash grouping, and Gemini Flash vision tags.
          </p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="studio-surface flex flex-wrap items-center gap-3 p-3">
        <div role="group" aria-label="Source type filter" className="inline-flex rounded-md border p-0.5" style={{ borderColor: "var(--border-control)" }}>
          {(["all", "paid", "organic"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setSourceType(mode)}
              className="min-h-[38px] rounded px-3 text-sm font-medium capitalize"
              style={{
                backgroundColor: sourceType === mode ? "var(--brand-teal)" : "transparent",
                color: sourceType === mode ? "var(--brand-teal-ink)" : "var(--ink-primary)",
              }}
            >
              {mode}
            </button>
          ))}
        </div>

        <label htmlFor="creative-sort" className="sr-only">
          Sort creatives by
        </label>
        <select
          id="creative-sort"
          className="studio-input w-auto text-sm"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
        >
          <option value="spend">Sort: Spend</option>
          <option value="roas">Sort: ROAS</option>
          <option value="cpa">Sort: Lowest CPA</option>
          <option value="hookRate">Sort: Hook Rate (3s)</option>
          <option value="ctr">Sort: CTR</option>
          <option value="organicEngagementRate">Sort: Organic Engagement</option>
        </select>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void load();
          }}
          className="flex flex-1 gap-2"
        >
          <label htmlFor="tag-search" className="sr-only">
            Filter by AI vision tag
          </label>
          <input
            id="tag-search"
            type="search"
            placeholder="Filter by vision tag (UGC, Demo, Question Hook, Discount)..."
            className="studio-input flex-1 text-sm"
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
          />
          <button type="submit" className="btn-secondary">
            Filter
          </button>
        </form>
      </div>

      {loading ? (
        <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>Loading creative leaderboard...</p>
      ) : creatives.length === 0 ? (
        <div className="studio-surface p-7">
          <h2 className="font-display text-lg font-medium">No creatives in this view</h2>
          <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
            Sync Meta Ads, Instagram Organic, TikTok, or upload an ad/post CSV to populate the proofing grid.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {creatives.map((c) => (
            <article key={c.id} className="studio-surface flex flex-col overflow-hidden">
              {/* Proofing Print Frame */}
              <div
                className="relative flex aspect-[16/10] w-full items-center justify-center overflow-hidden"
                style={{ backgroundColor: "var(--bg-sunken)" }}
              >
                {c.r2ThumbKey ? (
                  <img
                    src={`/api/w/${workspace.id}/media/${encodeURIComponent(c.r2ThumbKey)}`}
                    alt={c.title}
                    width={480}
                    height={300}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex flex-col items-center gap-1.5 text-xs" style={{ color: "var(--ink-secondary)" }}>
                    <FilmStrip size={28} aria-hidden="true" />
                    <span className="font-mono-num uppercase">{c.channel} · {c.mediaType}</span>
                  </div>
                )}

                {/* Scrim ensures WCAG AA readability over any creative thumbnail */}
                <div
                  className="absolute inset-x-0 bottom-0 flex items-center justify-between px-3 py-2 text-xs text-white"
                  style={{ background: "linear-gradient(to top, rgba(20,18,16,0.88), rgba(20,18,16,0))" }}
                >
                  <span className="font-mono-num uppercase">
                    {c.sourceType} · {c.channel.replace("_", " ")}
                  </span>
                  {c.groupedInstances > 1 && (
                    <span className="font-mono-num">{c.groupedInstances} instances</span>
                  )}
                </div>
              </div>

              <div className="flex flex-1 flex-col p-4">
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setSelected(c)}
                    className="text-left font-semibold leading-snug hover:underline"
                  >
                    {c.title}
                  </button>
                </div>

                {(c.fatigueFlag || c.boostCandidate) && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {c.fatigueFlag && (
                      <span
                        className="label-pill"
                        style={{
                          backgroundColor: "var(--status-warning-tint)",
                          color: "var(--status-warning)",
                          border: "1px solid var(--status-warning)",
                        }}
                      >
                        <WarningCircle size={12} aria-hidden="true" /> Fatigue risk
                      </span>
                    )}
                    {c.boostCandidate && (
                      <span
                        className="label-pill"
                        style={{
                          backgroundColor: "var(--accent-orange-tint)",
                          color: "var(--accent-orange)",
                          border: "1px solid var(--accent-orange)",
                        }}
                      >
                        <Flame size={12} aria-hidden="true" /> Boost candidate
                      </span>
                    )}
                  </div>
                )}

                <dl className="mt-3 grid grid-cols-3 gap-2 font-mono-num text-xs">
                  <div className="studio-sunken p-2">
                    <dt style={{ color: "var(--ink-secondary)" }}>Spend</dt>
                    <dd className="mt-0.5 font-medium">{formatMoney(c.metrics.spend, workspace.currency)}</dd>
                  </div>
                  <div className="studio-sunken p-2">
                    <dt style={{ color: "var(--ink-secondary)" }}>
                      {c.sourceType === "paid" ? "ROAS" : "Eng %"}
                    </dt>
                    <dd className="mt-0.5 font-medium">
                      {c.sourceType === "paid"
                        ? `${c.metrics.roas}x`
                        : `${c.metrics.organicEngagementRate}%`}
                    </dd>
                  </div>
                  <div className="studio-sunken p-2">
                    <dt style={{ color: "var(--ink-secondary)" }}>Hook 3s</dt>
                    <dd className="mt-0.5 font-medium">{c.metrics.hookRate}%</dd>
                  </div>
                </dl>

                {/* AI Vision Tags */}
                <div className="mt-3 flex flex-wrap gap-1">
                  {Object.entries(c.tags)
                    .filter(([k, v]) => k !== "tagged_at" && typeof v === "string" && v)
                    .slice(0, 4)
                    .map(([k, v]) => (
                      <span
                        key={k}
                        className="rounded px-2 py-0.5 font-mono-num text-[11px]"
                        style={{ backgroundColor: "var(--bg-sunken)", color: "var(--ink-secondary)" }}
                      >
                        {k}: {String(v)}
                      </span>
                    ))}
                </div>

                <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-4">
                  <button
                    type="button"
                    disabled={taggingId === c.id}
                    onClick={() => void handleAutoTag(c.id)}
                    className="btn-secondary min-h-[38px] px-2.5 text-xs"
                  >
                    <Tag size={14} aria-hidden="true" />
                    {taggingId === c.id ? "Tagging..." : "Auto-Tag"}
                  </button>
                  {c.boostCandidate ? (
                    <Link
                      to={`/w/${workspace.id}/approvals?boost=${c.id}`}
                      className="btn-primary min-h-[38px] px-3 text-xs"
                    >
                      Draft Paid Ad
                    </Link>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setSelected(c)}
                      className="btn-secondary min-h-[38px] px-3 text-xs"
                    >
                      Inspect
                    </button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Creative Detail Drawer */}
      {selected && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={selected.title}
          className="fixed inset-0 z-50 flex justify-end bg-black/40"
          onClick={() => setSelected(null)}
        >
          <div
            className="h-full w-full max-w-md overflow-y-auto border-l p-6"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
              boxShadow: "var(--overlay-shadow)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono-num text-xs uppercase" style={{ color: "var(--ink-secondary)" }}>
                  {selected.sourceType} · {selected.channel}
                </p>
                <h2 className="mt-1 font-display text-xl font-medium">{selected.title}</h2>
              </div>
              <button
                type="button"
                aria-label="Close creative inspector"
                onClick={() => setSelected(null)}
                className="btn-secondary min-h-[44px] w-[44px] p-0"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            {selected.caption && (
              <p className="mt-4 text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
                {selected.caption}
              </p>
            )}
            <dl className="mt-5 grid grid-cols-2 gap-3 font-mono-num text-xs">
              <div className="studio-sunken p-3">
                <dt style={{ color: "var(--ink-secondary)" }}>Spend</dt>
                <dd className="mt-1 text-base font-medium">{formatMoney(selected.metrics.spend, workspace.currency)}</dd>
              </div>
              <div className="studio-sunken p-3">
                <dt style={{ color: "var(--ink-secondary)" }}>Revenue / ROAS</dt>
                <dd className="mt-1 text-base font-medium">
                  {formatMoney(selected.metrics.revenue, workspace.currency)} ({selected.metrics.roas}x)
                </dd>
              </div>
              <div className="studio-sunken p-3">
                <dt style={{ color: "var(--ink-secondary)" }}>Hook / Hold Rate</dt>
                <dd className="mt-1 text-base font-medium">
                  {selected.metrics.hookRate}% / {selected.metrics.holdRate}%
                </dd>
              </div>
              <div className="studio-sunken p-3">
                <dt style={{ color: "var(--ink-secondary)" }}>CTR / Frequency</dt>
                <dd className="mt-1 text-base font-medium">
                  {selected.metrics.ctr}% / {selected.metrics.frequency}
                </dd>
              </div>
            </dl>
            <div className="mt-5">
              <h3 className="text-sm font-semibold">Vision Tags</h3>
              <pre className="studio-sunken mt-2 overflow-x-auto p-3 font-mono-num text-xs">
                {JSON.stringify(selected.tags, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
