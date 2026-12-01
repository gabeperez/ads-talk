import { WarningCircle } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useOutletContext } from "react-router-dom";
import type { WorkspaceOutletContext } from "../components/WorkspaceLayout.tsx";
import { apiFetch, formatMoney, formatNumber } from "../lib/api.ts";

interface AudienceRow {
  channel: string;
  dimensionValue: string;
  saturated: boolean;
  metrics: {
    spend: number;
    impressions: number;
    clicks: number;
    ctr: number;
    conversions: number;
    cpa: number;
    roas: number;
    frequency: number;
  };
}

const DIMENSIONS = [
  { id: "placement", label: "Placements" },
  { id: "geo", label: "Geography" },
  { id: "age_gender", label: "Age & Gender" },
  { id: "targeting", label: "Audiences & Targeting" },
  { id: "landing_page", label: "GA4 Landing Pages" },
] as const;

export function AudiencesPage() {
  const { workspace, days } = useOutletContext<WorkspaceOutletContext>();
  const [dimension, setDimension] = useState<(typeof DIMENSIONS)[number]["id"]>("placement");
  const [rows, setRows] = useState<AudienceRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    apiFetch<{ rows: AudienceRow[] }>(
      `/api/w/${workspace.id}/audiences?days=${days}&dimension=${dimension}`,
    )
      .then((res) => setRows(res.rows))
      .finally(() => setLoading(false));
  }, [workspace.id, days, dimension]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-medium md:text-3xl">Audiences & Placements</h1>
        <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
          Platform-reported breakdowns showing cost per result, saturation, and frequency. No fabricated user-level data.
        </p>
      </div>

      <div role="tablist" aria-label="Audience breakdown dimension" className="flex flex-wrap gap-2">
        {DIMENSIONS.map((d) => (
          <button
            key={d.id}
            type="button"
            role="tab"
            aria-selected={dimension === d.id}
            onClick={() => setDimension(d.id)}
            className={dimension === d.id ? "btn-teal" : "btn-secondary"}
          >
            {d.label}
          </button>
        ))}
      </div>

      <section className="studio-surface overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr style={{ backgroundColor: "var(--bg-sunken)", color: "var(--ink-secondary)" }}>
                <th className="px-5 py-3 font-semibold">Segment</th>
                <th className="px-4 py-3 font-semibold">Channel</th>
                <th className="px-4 py-3 text-right font-semibold">Spend</th>
                <th className="px-4 py-3 text-right font-semibold">Clicks / CTR</th>
                <th className="px-4 py-3 text-right font-semibold">Conv.</th>
                <th className="px-4 py-3 text-right font-semibold">CPA</th>
                <th className="px-4 py-3 text-right font-semibold">ROAS</th>
                <th className="px-5 py-3 text-right font-semibold">Frequency</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center" style={{ color: "var(--ink-secondary)" }}>
                    Loading {dimension} breakdown...
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center" style={{ color: "var(--ink-secondary)" }}>
                    No {dimension.replace("_", " ")} breakdown rows synced in this date window yet.
                  </td>
                </tr>
              ) : (
                rows.map((r, idx) => (
                  <tr key={`${r.channel}-${r.dimensionValue}-${idx}`} className="border-t" style={{ borderColor: "var(--border-subtle)" }}>
                    <td className="px-5 py-3 font-medium">
                      <div className="flex items-center gap-2">
                        <span>{r.dimensionValue}</span>
                        {r.saturated && (
                          <span
                            className="label-pill"
                            style={{
                              backgroundColor: "var(--status-warning-tint)",
                              color: "var(--status-warning)",
                              border: "1px solid var(--status-warning)",
                            }}
                          >
                            <WarningCircle size={12} aria-hidden="true" /> Saturated
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono-num text-xs">{r.channel}</td>
                    <td className="px-4 py-3 text-right font-mono-num">
                      {formatMoney(r.metrics.spend, workspace.currency)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono-num">
                      {formatNumber(r.metrics.clicks)} ({r.metrics.ctr}%)
                    </td>
                    <td className="px-4 py-3 text-right font-mono-num">{formatNumber(r.metrics.conversions)}</td>
                    <td className="px-4 py-3 text-right font-mono-num">
                      {formatMoney(r.metrics.cpa, workspace.currency)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono-num">{r.metrics.roas}x</td>
                    <td className="px-5 py-3 text-right font-mono-num">{r.metrics.frequency}</td>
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
