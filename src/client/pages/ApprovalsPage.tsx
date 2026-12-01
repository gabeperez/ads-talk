import {
  ArrowCounterClockwise,
  CheckCircle,
  PauseCircle,
  PlayCircle,
  Plus,
  ShieldWarning,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router-dom";
import type { WorkspaceOutletContext } from "../components/WorkspaceLayout.tsx";
import { ApiError, apiFetch, formatMoney } from "../lib/api.ts";

interface CampaignPlanItem {
  id: string;
  title: string;
  channel: string;
  accountId: string;
  status: string;
  max7dSpendExposure: number;
  draftedByClient: string;
  externalCampaignId: string | null;
  createdAt: string;
  guardrails: {
    passed: boolean;
    violations: string[];
    warnings: string[];
    max7dSpendExposure: number;
  };
  diff: {
    standardizedName: string;
    executionPath: string;
    budget: { daily: number; currency: string; max7dExposure: number };
    schedule: { startDate: string; endDate: string };
    targeting: { geos: string[]; ageMin: number; ageMax: number; audienceType: string };
    creatives: Array<{ creativeId: string; headline: string; cta: string; finalUrlWithUtms: string }>;
    rationale: string;
  };
}

interface AuditLogItem {
  id: string;
  actor_client: string;
  action: string;
  resource_type: string;
  summary: string;
  created_at: string;
}

interface WorkspaceCreativeItem {
  id: string;
  externalCreativeId: string;
  channel: string;
  title: string | null;
  mediaType: string;
  thumbnailUrl: string | null;
  r2MediaKey: string | null;
}

export function ApprovalsPage() {
  const { workspace } = useOutletContext<WorkspaceOutletContext>();
  const [params] = useSearchParams();
  const [plans, setPlans] = useState<CampaignPlanItem[]>([]);
  const [creatives, setCreatives] = useState<WorkspaceCreativeItem[]>([]);
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [killSwitch, setKillSwitch] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(Boolean(params.get("boost")));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Draft Campaign Builder form
  const [title, setTitle] = useState(params.get("boost") ? "Boost Organic Winner Test" : "");
  const [channel, setChannel] = useState<"meta_ads" | "tiktok_ads" | "google_ads" | "linkedin_ads" | "x_ads">("meta_ads");
  const [accountId, setAccountId] = useState("act_primary");
  const [selectedCreativeId, setSelectedCreativeId] = useState(params.get("boost") || "crt_studio_01");
  const [objective, setObjective] = useState<"conversions" | "leads" | "traffic" | "awareness">("conversions");
  const [dailyBudget, setDailyBudget] = useState("100");
  const [geos, setGeos] = useState("US, JP");
  const [headline, setHeadline] = useState("See what works across every channel");
  const [primaryText, setPrimaryText] = useState("Testing top creative angle with enforced UTMs and daily spend caps.");
  const [destinationUrl, setDestinationUrl] = useState("https://ads.gabe.social");
  const [rationale, setRationale] = useState("Launching controlled creative test based on recent CPA & hook-rate leaders.");

  const loadAll = async () => {
    setLoading(true);
    try {
      const [pRes, gRes, aRes, cRes] = await Promise.all([
        apiFetch<{ plans: CampaignPlanItem[] }>(`/api/w/${workspace.id}/plans`),
        apiFetch<{ policy: { kill_switch_active: boolean } }>(`/api/w/${workspace.id}/guardrails`),
        apiFetch<{ logs: AuditLogItem[] }>(`/api/w/${workspace.id}/audit-logs`),
        apiFetch<{ creatives: WorkspaceCreativeItem[] }>(`/api/w/${workspace.id}/creatives?days=90`),
      ]);
      setPlans(pRes.plans);
      setKillSwitch(gRes.policy.kill_switch_active);
      setLogs(aRes.logs);
      setCreatives(cRes.creatives);
      const firstCreative = cRes.creatives[0];
      if (!params.get("boost") && firstCreative) {
        setSelectedCreativeId((prev) =>
          prev === "crt_studio_01" ? firstCreative.id : prev,
        );
      }
    } finally {
      setLoading(false);
    }
  };

  const findCreative = (cid: string | undefined) =>
    cid ? creatives.find((c) => c.id === cid || c.externalCreativeId === cid) : undefined;

  const getMediaSrc = (c: WorkspaceCreativeItem | undefined) =>
    c?.r2MediaKey
      ? `/api/w/${workspace.id}/media/${encodeURIComponent(c.r2MediaKey)}`
      : c?.thumbnailUrl || null;

  useEffect(() => {
    void loadAll();
  }, [workspace.id]);

  const runAction = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Action failed");
    }
  };

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCampaignSlug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "") || "campaign_test";

    await runAction(async () => {
      await apiFetch(`/api/w/${workspace.id}/plans`, {
        method: "POST",
        body: JSON.stringify({
          title,
          channel,
          accountId,
          objective,
          dailyBudget: Number(dailyBudget),
          currency: workspace.currency,
          startDate: new Date().toISOString().slice(0, 10),
          targeting: {
            geos: geos.split(",").map((g) => g.trim()).filter(Boolean),
            ageMin: 21,
            ageMax: 55,
            placements: ["automatic"],
            audienceType: "broad",
          },
          creatives: [
            {
              creativeId: selectedCreativeId || "crt_studio_01",
              headline,
              primaryText,
              cta: "Learn More",
              destinationUrl,
            },
          ],
          utmParams: {
            utm_source: channel.replace("_ads", ""),
            utm_medium: "paid_social",
            utm_campaign: cleanCampaignSlug,
            utm_content: selectedCreativeId || "creative_01",
          },
          executionMode: channel === "meta_ads" || channel === "tiktok_ads" ? "official_mcp" : "direct_api",
          rationale,
        }),
      });
      setBuilderOpen(false);
      setTitle("");
    });
  };

  const toggleKillSwitch = () =>
    void runAction(() =>
      apiFetch(`/api/w/${workspace.id}/kill-switch`, {
        method: "POST",
        body: JSON.stringify({ active: !killSwitch }),
      }),
    );

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-2xl font-medium md:text-3xl">Campaigns & Approval Queue</h1>
          <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
            Every LLM-drafted or manual campaign lands here first, stages <strong>PAUSED</strong> inside workspace spend caps, and requires explicit human confirmation to activate.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setBuilderOpen(true)} className="btn-teal">
            <Plus size={18} aria-hidden="true" />
            Draft Campaign Plan
          </button>
          <button type="button" onClick={toggleKillSwitch} className="btn-danger">
            <PauseCircle size={18} aria-hidden="true" />
            {killSwitch ? "Release Kill Switch" : "Kill Switch: Pause All"}
          </button>
        </div>
      </div>

      {killSwitch && (
        <div
          role="alert"
          className="studio-surface flex items-center gap-3 p-4 text-sm font-medium"
          style={{
            backgroundColor: "var(--status-danger-tint)",
            borderColor: "var(--status-danger)",
            color: "var(--status-danger)",
          }}
        >
          <ShieldWarning size={22} aria-hidden="true" />
          Workspace Kill Switch is ENGAGED. All active plans have been paused and no campaigns can be approved or activated.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="studio-surface p-4 text-sm"
          style={{
            backgroundColor: "var(--status-danger-tint)",
            borderColor: "var(--status-danger)",
            color: "var(--status-danger)",
          }}
        >
          {error}
        </div>
      )}

      {loading ? (
        <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>Loading approval queue...</p>
      ) : plans.length === 0 ? (
        <div className="studio-surface p-7">
          <h2 className="font-display text-lg font-medium">No campaign plans queued</h2>
          <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
            Ask Claude, ChatGPT, or Gemini to call <code className="font-mono-num">draft_campaign</code>, or click &ldquo;Draft Campaign Plan&rdquo; above to stage your first guarded launch.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {plans.map((p) => (
            <article key={p.id} className="studio-surface p-5">
              <div className="flex flex-col justify-between gap-3 border-b pb-4 md:flex-row md:items-start" style={{ borderColor: "var(--border-subtle)" }}>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono-num text-xs font-semibold uppercase" style={{ color: "var(--brand-teal)" }}>
                      {p.channel} · {p.accountId}
                    </span>
                    <span
                      className="label-pill"
                      style={{
                        backgroundColor:
                          p.status === "pending_approval"
                            ? "var(--accent-orange-tint)"
                            : p.status === "active"
                              ? "var(--brand-teal-tint)"
                              : "var(--bg-sunken)",
                        color:
                          p.status === "pending_approval"
                            ? "var(--accent-orange)"
                            : p.status === "active"
                              ? "var(--brand-teal)"
                              : "var(--ink-secondary)",
                        border: "1px solid currentColor",
                      }}
                    >
                      {p.status.replace("_", " ")}
                    </span>
                    <span className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                      Drafted via {p.draftedByClient}
                    </span>
                  </div>
                  <h2 className="mt-1.5 font-display text-xl font-medium">{p.title}</h2>
                  <p className="mt-0.5 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                    Standardized name: {p.diff.standardizedName}
                  </p>
                </div>

                <div className="studio-sunken px-4 py-2.5 text-right font-mono-num">
                  <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>Max 7-Day Exposure</p>
                  <p className="text-lg font-semibold" style={{ color: "var(--accent-orange)" }}>
                    {formatMoney(p.max7dSpendExposure, p.diff.budget.currency)}
                  </p>
                  <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                    {formatMoney(p.diff.budget.daily, p.diff.budget.currency)} / day
                  </p>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 text-sm md:grid-cols-12">
                {(() => {
                  const primaryCreativeSpec = p.diff.creatives[0];
                  const matchedCreative = findCreative(primaryCreativeSpec?.creativeId);
                  const previewSrc = getMediaSrc(matchedCreative);
                  return (
                    <div className="md:col-span-3">
                      <p className="text-xs font-semibold uppercase" style={{ color: "var(--ink-secondary)" }}>
                        Creative Preview
                      </p>
                      <div className="studio-sunken mt-1.5 overflow-hidden rounded-lg">
                        <div className="aspect-[16/10] w-full overflow-hidden bg-black/5">
                          {previewSrc && matchedCreative?.mediaType === "video" ? (
                            <video
                              src={previewSrc}
                              width={320}
                              height={200}
                              controls
                              playsInline
                              preload="metadata"
                              className="h-full w-full object-cover"
                            />
                          ) : previewSrc ? (
                            <img
                              src={previewSrc}
                              alt={matchedCreative?.title || primaryCreativeSpec?.headline || "Campaign creative"}
                              width={320}
                              height={200}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full flex-col items-center justify-center p-2 text-center">
                              <span className="font-mono-num text-[11px] uppercase" style={{ color: "var(--ink-secondary)" }}>
                                {primaryCreativeSpec?.creativeId || "External Creative"}
                              </span>
                            </div>
                          )}
                        </div>
                        {primaryCreativeSpec && (
                          <div className="px-2.5 py-2">
                            <p className="truncate text-xs font-medium">{primaryCreativeSpec.headline}</p>
                            <p className="font-mono-num text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                              CTA: {primaryCreativeSpec.cta}
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                <div className="md:col-span-3">
                  <p className="text-xs font-semibold uppercase" style={{ color: "var(--ink-secondary)" }}>
                    Execution Route & Schedule
                  </p>
                  <p className="mt-1 text-xs">{p.diff.executionPath}</p>
                  <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                    {p.diff.schedule.startDate} &rarr; {p.diff.schedule.endDate}
                  </p>
                  {p.externalCampaignId && (
                    <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--brand-teal)" }}>
                      Platform ID: {p.externalCampaignId}
                    </p>
                  )}
                </div>

                <div className="md:col-span-3">
                  <p className="text-xs font-semibold uppercase" style={{ color: "var(--ink-secondary)" }}>
                    Targeting & Creative UTMs
                  </p>
                  <p className="mt-1 text-xs">
                    Geos: {p.diff.targeting.geos.join(", ")} · Ages {p.diff.targeting.ageMin}-{p.diff.targeting.ageMax} ({p.diff.targeting.audienceType})
                  </p>
                  {p.diff.creatives[0] && (
                    <p className="mt-1 truncate font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                      {p.diff.creatives[0].finalUrlWithUtms}
                    </p>
                  )}
                </div>

                <div className="md:col-span-3">
                  <p className="text-xs font-semibold uppercase" style={{ color: "var(--ink-secondary)" }}>
                    Guardrail Preflight
                  </p>
                  {p.guardrails.passed ? (
                    <p className="mt-1 flex items-center gap-1.5 text-xs font-semibold" style={{ color: "var(--status-positive)" }}>
                      <CheckCircle size={16} aria-hidden="true" /> Passed all workspace spend & UTM checks
                    </p>
                  ) : (
                    <ul className="mt-1 space-y-1 text-xs" style={{ color: "var(--status-danger)" }}>
                      {p.guardrails.violations.map((v) => (
                        <li key={v} className="flex items-start gap-1">
                          <WarningCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                          <span>{v}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-2 border-t pt-4" style={{ borderColor: "var(--border-subtle)" }}>
                {p.status === "pending_approval" && (
                  <>
                    <button
                      type="button"
                      disabled={!p.guardrails.passed || killSwitch}
                      onClick={() =>
                        void runAction(() =>
                          apiFetch(`/api/w/${workspace.id}/plans/${p.id}/approve`, { method: "POST" }),
                        )
                      }
                      className="btn-primary"
                    >
                      <CheckCircle size={18} aria-hidden="true" />
                      Approve &amp; Stage PAUSED
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void runAction(() =>
                          apiFetch(`/api/w/${workspace.id}/plans/${p.id}/reject`, { method: "POST" }),
                        )
                      }
                      className="btn-secondary"
                    >
                      Reject
                    </button>
                  </>
                )}

                {p.status === "approved_paused" && (
                  <>
                    <button
                      type="button"
                      disabled={killSwitch}
                      onClick={() =>
                        void runAction(() =>
                          apiFetch(`/api/w/${workspace.id}/plans/${p.id}/activate`, { method: "POST" }),
                        )
                      }
                      className="btn-teal"
                    >
                      <PlayCircle size={18} aria-hidden="true" />
                      Step 2: Confirm Activate Live
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void runAction(() =>
                          apiFetch(`/api/w/${workspace.id}/plans/${p.id}/rollback`, { method: "POST" }),
                        )
                      }
                      className="btn-secondary"
                    >
                      <ArrowCounterClockwise size={16} aria-hidden="true" />
                      Rollback
                    </button>
                  </>
                )}

                {p.status === "active" && (
                  <button
                    type="button"
                    onClick={() =>
                      void runAction(() =>
                        apiFetch(`/api/w/${workspace.id}/plans/${p.id}/rollback`, { method: "POST" }),
                      )
                    }
                    className="btn-danger"
                  >
                    <ArrowCounterClockwise size={16} aria-hidden="true" />
                    Pause &amp; Rollback
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Immutable Audit Log */}
      <section className="studio-surface overflow-hidden">
        <div className="border-b px-5 py-4" style={{ borderColor: "var(--border-subtle)" }}>
          <h2 className="font-display text-lg font-medium">Immutable Audit Log</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr style={{ backgroundColor: "var(--bg-sunken)", color: "var(--ink-secondary)" }}>
                <th className="px-5 py-2.5">Timestamp</th>
                <th className="px-4 py-2.5">Actor</th>
                <th className="px-4 py-2.5">Action</th>
                <th className="px-5 py-2.5">Summary</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-5 py-6 text-center" style={{ color: "var(--ink-secondary)" }}>
                    No audit events logged yet.
                  </td>
                </tr>
              ) : (
                logs.slice(0, 25).map((l) => (
                  <tr key={l.id} className="border-t" style={{ borderColor: "var(--border-subtle)" }}>
                    <td className="px-5 py-2.5 font-mono-num">{l.created_at.slice(0, 19).replace("T", " ")}</td>
                    <td className="px-4 py-2.5 font-mono-num">{l.actor_client}</td>
                    <td className="px-4 py-2.5 font-mono-num">{l.action}</td>
                    <td className="px-5 py-2.5">{l.summary}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Draft Campaign Modal */}
      {builderOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Draft campaign plan"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setBuilderOpen(false)}
        >
          <form
            onSubmit={handleCreateDraft}
            className="studio-surface max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto p-6"
            style={{ boxShadow: "var(--overlay-shadow)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-medium">Draft Guarded Campaign Plan</h2>
              <button
                type="button"
                aria-label="Close draft modal"
                onClick={() => setBuilderOpen(false)}
                className="btn-secondary min-h-[44px] w-[44px] p-0"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div>
              <label htmlFor="plan-title" className="mb-1 block text-sm font-medium">Campaign Title</label>
              <input id="plan-title" type="text" required className="studio-input" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="plan-channel" className="mb-1 block text-sm font-medium">Channel</label>
                <select id="plan-channel" className="studio-input" value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)}>
                  <option value="meta_ads">Meta Ads (Official MCP)</option>
                  <option value="tiktok_ads">TikTok Ads (Official MCP)</option>
                  <option value="google_ads">Google Ads</option>
                  <option value="linkedin_ads">LinkedIn Ads</option>
                  <option value="x_ads">X Ads</option>
                </select>
              </div>
              <div>
                <label htmlFor="plan-account" className="mb-1 block text-sm font-medium">Ad Account ID</label>
                <input id="plan-account" type="text" required className="studio-input" value={accountId} onChange={(e) => setAccountId(e.target.value)} />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label htmlFor="plan-obj" className="mb-1 block text-sm font-medium">Objective</label>
                <select id="plan-obj" className="studio-input" value={objective} onChange={(e) => setObjective(e.target.value as typeof objective)}>
                  <option value="conversions">Conversions</option>
                  <option value="leads">Leads</option>
                  <option value="traffic">Traffic</option>
                  <option value="awareness">Awareness</option>
                </select>
              </div>
              <div>
                <label htmlFor="plan-budget" className="mb-1 block text-sm font-medium">Daily Budget</label>
                <input id="plan-budget" type="number" min="1" step="1" required className="studio-input" value={dailyBudget} onChange={(e) => setDailyBudget(e.target.value)} />
              </div>
              <div>
                <label htmlFor="plan-geos" className="mb-1 block text-sm font-medium">Geos (ISO)</label>
                <input id="plan-geos" type="text" required className="studio-input" value={geos} onChange={(e) => setGeos(e.target.value)} />
              </div>
            </div>
            <div>
              <label htmlFor="plan-creative" className="mb-1 block text-sm font-medium">Creative Asset</label>
              <select
                id="plan-creative"
                className="studio-input"
                value={selectedCreativeId}
                onChange={(e) => setSelectedCreativeId(e.target.value)}
              >
                {creatives.length === 0 ? (
                  <option value="crt_studio_01">Default Studio Creative (crt_studio_01)</option>
                ) : (
                  creatives.map((c) => (
                    <option key={c.id} value={c.id}>
                      {(c.title || c.externalCreativeId)} ({c.mediaType} · {c.channel.replace("_", " ")})
                    </option>
                  ))
                )}
              </select>
              {(() => {
                const chosen = findCreative(selectedCreativeId);
                const chosenSrc = getMediaSrc(chosen);
                if (!chosenSrc) return null;
                return (
                  <div className="studio-sunken mt-2 overflow-hidden rounded-lg">
                    <div className="aspect-[16/9] max-h-40 w-full overflow-hidden bg-black/5">
                      {chosen?.mediaType === "video" ? (
                        <video
                          src={chosenSrc}
                          width={320}
                          height={180}
                          controls
                          playsInline
                          preload="metadata"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <img
                          src={chosenSrc}
                          alt={chosen?.title || "Selected creative preview"}
                          width={320}
                          height={180}
                          className="h-full w-full object-cover"
                        />
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
            <div>
              <label htmlFor="plan-headline" className="mb-1 block text-sm font-medium">Ad Headline</label>
              <input id="plan-headline" type="text" required className="studio-input" value={headline} onChange={(e) => setHeadline(e.target.value)} />
            </div>
            <div>
              <label htmlFor="plan-copy" className="mb-1 block text-sm font-medium">Primary Text</label>
              <textarea id="plan-copy" rows={2} required className="studio-input" value={primaryText} onChange={(e) => setPrimaryText(e.target.value)} />
            </div>
            <div>
              <label htmlFor="plan-url" className="mb-1 block text-sm font-medium">Landing Page URL (UTMs appended automatically)</label>
              <input id="plan-url" type="url" required className="studio-input" value={destinationUrl} onChange={(e) => setDestinationUrl(e.target.value)} />
            </div>
            <div>
              <label htmlFor="plan-rationale" className="mb-1 block text-sm font-medium">Rationale</label>
              <input id="plan-rationale" type="text" required className="studio-input" value={rationale} onChange={(e) => setRationale(e.target.value)} />
            </div>
            <button type="submit" className="btn-primary w-full">
              Validate &amp; Submit to Approval Queue
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
