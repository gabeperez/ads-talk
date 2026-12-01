import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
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
import { ThemeToggle } from "../components/ThemeToggle.tsx";
import { ApiError, apiFetch, formatMoney } from "../lib/api.ts";

interface SharePayload {
  dashboard: {
    id: string;
    title: string;
    description: string | null;
    workspaceName: string;
    currency: string;
  };
  data: {
    dateRange: { startDate: string; endDate: string };
    totals: {
      spend: number;
      revenue: number;
      blendedMer: number;
      cpa: number;
      roas: number;
    };
    trend: Array<{ label: string; metrics: { spend: number; revenue: number } }>;
    byChannel: Array<{
      label: string;
      metrics: { spend: number; revenue: number; conversions: number; cpa: number; roas: number };
    }>;
  };
}

export function SharedDashboardPage() {
  const { shareToken } = useParams<{ shareToken: string }>();
  const [payload, setPayload] = useState<SharePayload | null>(null);
  const [passcodeRequired, setPasscodeRequired] = useState(false);
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async (code?: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<SharePayload>(`/api/share/${shareToken}`, {
        headers: code ? { "x-share-passcode": code } : undefined,
      });
      setPayload(data);
      setPasscodeRequired(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setPasscodeRequired(true);
      } else {
        setError(err instanceof ApiError ? err.message : "Could not load shared dashboard");
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (shareToken) void load();
  }, [shareToken]);

  return (
    <div className="min-h-screen" style={{ backgroundColor: "var(--bg-canvas)", color: "var(--ink-primary)" }}>
      <header className="border-b" style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-surface)" }}>
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-4">
          <div>
            <p className="font-display text-lg font-semibold">
              {payload?.dashboard.workspaceName || "Ads Talk Client Report"}
            </p>
            <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              Read-only pinned dashboard share
            </p>
          </div>
          <ThemeToggle />
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-5 py-8">
        {loading && <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>Loading shared report...</p>}

        {passcodeRequired && !loading && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void load(passcode);
            }}
            className="studio-surface mx-auto max-w-sm space-y-4 p-6"
          >
            <h1 className="font-display text-xl font-medium">Passcode required</h1>
            <label htmlFor="share-passcode" className="block text-sm font-medium">
              Enter report passcode
            </label>
            <input
              id="share-passcode"
              type="password"
              required
              className="studio-input"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
            />
            <button type="submit" className="btn-primary w-full">
              Unlock Report
            </button>
          </form>
        )}

        {error && !loading && (
          <div className="studio-surface p-6 text-sm" style={{ color: "var(--status-danger)" }}>
            {error}
          </div>
        )}

        {payload && !loading && (
          <div className="space-y-6">
            <div>
              <h1 className="font-display text-2xl font-medium">{payload.dashboard.title}</h1>
              <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                Window: {payload.data.dateRange.startDate} to {payload.data.dateRange.endDate} ({payload.dashboard.currency})
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
              <div className="studio-surface p-4">
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>Total Spend</p>
                <p className="mt-1 font-mono-num text-2xl font-medium">
                  {formatMoney(payload.data.totals.spend, payload.dashboard.currency)}
                </p>
              </div>
              <div className="studio-surface p-4">
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>Revenue</p>
                <p className="mt-1 font-mono-num text-2xl font-medium">
                  {formatMoney(payload.data.totals.revenue, payload.dashboard.currency)}
                </p>
              </div>
              <div className="studio-surface p-4">
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>Blended MER</p>
                <p className="mt-1 font-mono-num text-2xl font-medium">{payload.data.totals.blendedMer}x</p>
              </div>
              <div className="studio-surface p-4">
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>Blended CPA</p>
                <p className="mt-1 font-mono-num text-2xl font-medium">
                  {formatMoney(payload.data.totals.cpa, payload.dashboard.currency)}
                </p>
              </div>
            </div>

            <div className="studio-surface p-5">
              <h2 className="font-display text-lg font-medium">Spend vs. Revenue Trend</h2>
              <div className="mt-4 h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart
                    data={payload.data.trend.map((r) => ({
                      date: r.label,
                      spend: r.metrics.spend,
                      revenue: r.metrics.revenue,
                    }))}
                  >
                    <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" />
                    <XAxis dataKey="date" tick={{ fill: "var(--ink-secondary)", fontSize: 12 }} />
                    <YAxis tick={{ fill: "var(--ink-secondary)", fontSize: 12 }} />
                    <Tooltip content={<StudioChartTooltip currency={payload.dashboard.currency} />} />
                    <Area isAnimationActive={false} type="monotone" dataKey="revenue" stroke="var(--chart-1)" fill="var(--brand-teal-tint)" />
                    <Area isAnimationActive={false} type="monotone" dataKey="spend" stroke="var(--chart-2)" fill="var(--accent-orange-tint)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
