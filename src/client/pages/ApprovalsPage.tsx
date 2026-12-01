import {
  ArrowSquareOut,
  Broom,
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

interface MetaExecution {
  campaignId: string | null;
  adSetId: string | null;
  creatives: Array<{ specCreativeId: string; creativeId: string | null; adId: string | null }>;
  cleanup?: { deleted: string[]; failed: Array<{ id: string; error: string }> };
}

interface CampaignPlanItem {
  id: string;
  title: string;
  channel: string;
  accountId: string;
  status: string;
  launchable: boolean;
  launchBlockedReason: string | null;
  max7dSpendExposure: number;
  draftedByClient: string;
  externalCampaignId: string | null;
  execution: MetaExecution | null;
  adsManagerUrl: string | null;
  platformStatus: string | null;
  platformError: string | null;
  platformCheckedAt: string | null;
  canRecover: boolean;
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

interface KillSwitchResponse {
  killSwitchActive: boolean;
  ok: boolean;
  pausedCount: number;
  failed: Array<{ planId: string; title: string; campaignId: string; error: string | null }>;
}

const STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  pending_approval: "Pending approval",
  launching: "Launching on Meta",
  launch_failed: "Launch failed",
  approved_paused: "Paused on Meta",
  active: "Active on Meta",
  rejected: "Rejected",
  rolled_back: "Rolled back (legacy)",
};

const META_CTAS = [
  ["LEARN_MORE", "Learn More"],
  ["SHOP_NOW", "Shop Now"],
  ["SIGN_UP", "Sign Up"],
  ["SUBSCRIBE", "Subscribe"],
  ["GET_OFFER", "Get Offer"],
  ["GET_QUOTE", "Get Quote"],
  ["ORDER_NOW", "Order Now"],
  ["APPLY_NOW", "Apply Now"],
  ["BOOK_NOW", "Book Now"],
  ["CONTACT_US", "Contact Us"],
  ["DOWNLOAD", "Download"],
] as const;

// Turns a 400 "Validation failed" (zod flatten) into readable text.
function describeApiError(err: unknown): string {
  if (!(err instanceof ApiError)) return "Action failed";
  const d = err.details as { formErrors?: string[]; fieldErrors?: Record<string, string[]> } | undefined;
  if (d && (d.formErrors || d.fieldErrors)) {
    const msgs = [...(d.formErrors ?? []), ...Object.values(d.fieldErrors ?? {}).flat()];
    if (msgs.length > 0) return `${err.message}: ${msgs.join(" ")}`;
  }
  return err.message;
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
  const [busyPlanId, setBusyPlanId] = useState<string | null>(null);
  const [confirmActivateId, setConfirmActivateId] = useState<string | null>(null);
  const [killResult, setKillResult] = useState<KillSwitchResponse | null>(null);

  // Draft Campaign Builder form
  const [title, setTitle] = useState(params.get("boost") ? "Boost Organic Winner Test" : "");
  const [channel, setChannel] = useState<"meta_ads" | "tiktok_ads" | "google_ads" | "linkedin_ads" | "x_ads">("meta_ads");
  const [accountId, setAccountId] = useState("");
  const [selectedCreativeId, setSelectedCreativeId] = useState(params.get("boost") || "crt_studio_01");
  const [objective, setObjective] = useState<"conversions" | "leads" | "traffic" | "awareness">("conversions");
  const [dailyBudget, setDailyBudget] = useState("100");
  const [geos, setGeos] = useState("US, JP");
  const [headline, setHeadline] = useState("See what works across every channel");
  const [primaryText, setPrimaryText] = useState("Testing top creative angle with enforced UTMs and daily spend caps.");
  const [destinationUrl, setDestinationUrl] = useState("https://ads.gabe.social");
  const [metaPageId, setMetaPageId] = useState("");
  const [metaPixelId, setMetaPixelId] = useState("");
  const [cta, setCta] = useState<string>("LEARN_MORE");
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

  const runAction = async (fn: () => Promise<unknown>, planId?: string) => {
    setError(null);
    if (planId) setBusyPlanId(planId);
    try {
      await fn();
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setBusyPlanId(null);
      await loadAll();
    }
  };

  const planAction = (planId: string, action: "approve" | "activate" | "pause" | "reject" | "recover") =>
    void runAction(
      () => apiFetch(`/api/w/${workspace.id}/plans/${planId}/${action}`, { method: "POST" }),
      planId,
    );

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCampaignSlug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "") || "campaign_test";

    const chosen = findCreative(selectedCreativeId);
    const isMeta = channel === "meta_ads";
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
              cta: isMeta ? cta : "Learn More",
              destinationUrl,
              imageR2Key: chosen?.mediaType === "image" && chosen.r2MediaKey ? chosen.r2MediaKey : undefined,
            },
          ],
          meta: isMeta
            ? {
                pageId: metaPageId.trim(),
                pixelId: metaPixelId.trim() || undefined,
                specialAdCategories: [],
                advantageAudience: false,
              }
            : undefined,
          utmParams: {
            utm_source: channel.replace("_ads", ""),
            utm_medium: "paid_social",
            utm_campaign: cleanCampaignSlug,
            utm_content: selectedCreativeId || "creative_01",
          },
          executionMode: "direct_api",
          rationale,
        }),
      });
      setBuilderOpen(false);
      setTitle("");
    });
  };

  const toggleKillSwitch = () =>
    void runAction(async () => {
      setKillResult(null);
      const res = await apiFetch<KillSwitchResponse>(`/api/w/${workspace.id}/kill-switch`, {
        method: "POST",
        body: JSON.stringify({ active: !killSwitch }),
      });
      if (res.killSwitchActive) setKillResult(res);
    });

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-2xl font-medium md:text-3xl">Campaigns & Approval Queue</h1>
          <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
            Every LLM-drafted or manual campaign lands here first. Approving a Meta plan creates it on your ad account as <strong>PAUSED</strong>, and a second confirmation is needed to start spending. Other channels are draft only for now.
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
          Workspace Kill Switch is ENGAGED. No campaign can be approved or activated until it is released.
        </div>
      )}

      {killResult && killResult.failed.length > 0 && (
        <div
          role="alert"
          className="studio-surface p-4 text-sm"
          style={{
            backgroundColor: "var(--status-danger-tint)",
            borderColor: "var(--status-danger)",
            color: "var(--status-danger)",
            borderWidth: 2,
          }}
        >
          <p className="flex items-center gap-2 font-semibold">
            <WarningCircle size={20} aria-hidden="true" />
            {killResult.failed.length} campaign{killResult.failed.length === 1 ? "" : "s"} could NOT be paused on Meta and may still be spending. Pause {killResult.failed.length === 1 ? "it" : "them"} in Ads Manager now.
          </p>
          <ul className="mt-2 space-y-1">
            {killResult.failed.map((f) => (
              <li key={f.planId}>
                <strong>{f.title}</strong> (campaign <span className="font-mono-num">{f.campaignId}</span>): {f.error}
              </li>
            ))}
          </ul>
        </div>
      )}

      {killResult && killResult.failed.length === 0 && (
        <div role="status" className="studio-surface p-4 text-sm">
          Paused {killResult.pausedCount} campaign{killResult.pausedCount === 1 ? "" : "s"} on Meta. Meta confirmed each one as PAUSED.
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
                      {STATUS_LABELS[p.status] ?? p.status.replace(/_/g, " ")}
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
                  {!p.launchable && (
                    <p className="mt-1 text-xs" style={{ color: "var(--accent-orange)" }}>
                      {p.launchBlockedReason}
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

              {(p.externalCampaignId || p.execution) && (
                <div className="studio-sunken mt-4 rounded-lg p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold uppercase" style={{ color: "var(--ink-secondary)" }}>
                      On Meta
                    </p>
                    {p.adsManagerUrl && (
                      <a
                        href={p.adsManagerUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[44px] items-center gap-1 font-medium"
                        style={{ color: "var(--brand-teal)" }}
                      >
                        Open in Ads Manager
                        <ArrowSquareOut size={14} aria-hidden="true" />
                        <span className="sr-only">(opens in a new tab)</span>
                      </a>
                    )}
                  </div>
                  <dl className="mt-1 grid grid-cols-1 gap-x-4 gap-y-1 font-mono-num sm:grid-cols-2">
                    <div>
                      <dt className="inline" style={{ color: "var(--ink-secondary)" }}>Delivery status: </dt>
                      <dd className="inline font-semibold">{p.platformStatus ?? "Not checked yet"}</dd>
                    </div>
                    {p.platformCheckedAt && (
                      <div>
                        <dt className="inline" style={{ color: "var(--ink-secondary)" }}>Checked: </dt>
                        <dd className="inline">{p.platformCheckedAt.slice(0, 19).replace("T", " ")} UTC</dd>
                      </div>
                    )}
                    <div>
                      <dt className="inline" style={{ color: "var(--ink-secondary)" }}>Campaign: </dt>
                      <dd className="inline">{p.externalCampaignId ?? "None (deleted or never created)"}</dd>
                    </div>
                    {p.execution?.adSetId && (
                      <div>
                        <dt className="inline" style={{ color: "var(--ink-secondary)" }}>Ad set: </dt>
                        <dd className="inline">{p.execution.adSetId}</dd>
                      </div>
                    )}
                    {p.execution?.creatives.map((cr, i) => (
                      <div key={`${cr.specCreativeId}-${i}`} className="sm:col-span-2">
                        <dt className="inline" style={{ color: "var(--ink-secondary)" }}>Creative {i + 1}: </dt>
                        <dd className="inline">
                          {cr.creativeId ?? "not created"} · Ad {cr.adId ?? "not created"}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}

              {p.platformError && (
                <div
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-lg border p-3 text-xs"
                  style={{
                    backgroundColor: "var(--status-danger-tint)",
                    borderColor: "var(--status-danger)",
                    color: "var(--status-danger)",
                  }}
                >
                  <WarningCircle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{p.platformError}</span>
                </div>
              )}

              {confirmActivateId === p.id && p.status === "approved_paused" && (
                <div
                  role="alertdialog"
                  aria-labelledby={`confirm-${p.id}`}
                  className="mt-4 rounded-lg border p-4 text-sm"
                  style={{ borderColor: "var(--accent-orange)", backgroundColor: "var(--accent-orange-tint)" }}
                >
                  <p id={`confirm-${p.id}`} className="font-semibold">
                    Start spending on Meta?
                  </p>
                  <p className="mt-1">
                    This sets campaign <span className="font-mono-num">{p.externalCampaignId}</span> to ACTIVE with a daily
                    budget of <strong>{formatMoney(p.diff.budget.daily, p.diff.budget.currency)}</strong> ({p.diff.budget.currency}).
                    Over 7 days it can spend up to {formatMoney(p.max7dSpendExposure, p.diff.budget.currency)}.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={killSwitch || busyPlanId === p.id}
                      onClick={() => {
                        setConfirmActivateId(null);
                        planAction(p.id, "activate");
                      }}
                      className="btn-teal"
                    >
                      <PlayCircle size={18} aria-hidden="true" />
                      Confirm: activate at {formatMoney(p.diff.budget.daily, p.diff.budget.currency)}/day
                    </button>
                    <button type="button" onClick={() => setConfirmActivateId(null)} className="btn-secondary">
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-5 flex flex-wrap items-center gap-2 border-t pt-4" style={{ borderColor: "var(--border-subtle)" }}>
                {busyPlanId === p.id && (
                  <p role="status" className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                    Waiting for Meta...
                  </p>
                )}

                {(p.status === "pending_approval" || (p.status === "launch_failed" && !p.externalCampaignId)) && (
                  <>
                    <button
                      type="button"
                      disabled={!p.launchable || !p.guardrails.passed || killSwitch || busyPlanId === p.id}
                      aria-describedby={!p.launchable ? `blocked-${p.id}` : undefined}
                      onClick={() => planAction(p.id, "approve")}
                      className="btn-primary"
                    >
                      <CheckCircle size={18} aria-hidden="true" />
                      {p.status === "launch_failed" ? "Retry: create PAUSED on Meta" : "Approve: create PAUSED on Meta"}
                    </button>
                    <button
                      type="button"
                      disabled={busyPlanId === p.id}
                      onClick={() => planAction(p.id, "reject")}
                      className="btn-secondary"
                    >
                      Reject
                    </button>
                    {!p.launchable && (
                      <p id={`blocked-${p.id}`} className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                        Approval is off because launching on {p.channel.replace("_ads", "")} is not available yet.
                      </p>
                    )}
                  </>
                )}

                {p.status === "approved_paused" && p.externalCampaignId && (
                  <>
                    <button
                      type="button"
                      disabled={killSwitch || busyPlanId === p.id}
                      onClick={() => setConfirmActivateId(p.id)}
                      className="btn-teal"
                    >
                      <PlayCircle size={18} aria-hidden="true" />
                      Step 2: Activate on Meta
                    </button>
                    <button
                      type="button"
                      disabled={busyPlanId === p.id}
                      onClick={() => planAction(p.id, "pause")}
                      className="btn-secondary"
                    >
                      <PauseCircle size={16} aria-hidden="true" />
                      Pause again on Meta
                    </button>
                  </>
                )}

                {p.status === "active" && (
                  <button
                    type="button"
                    disabled={busyPlanId === p.id}
                    onClick={() => planAction(p.id, "pause")}
                    className="btn-danger"
                  >
                    <PauseCircle size={16} aria-hidden="true" />
                    Pause on Meta
                  </button>
                )}

                {p.canRecover && (
                  <button
                    type="button"
                    disabled={busyPlanId === p.id}
                    onClick={() => planAction(p.id, "recover")}
                    className="btn-secondary"
                  >
                    <Broom size={16} aria-hidden="true" />
                    Clean up on Meta
                  </button>
                )}

                {p.status === "launching" && !p.canRecover && (
                  <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                    Launch in progress. If it has not finished after 5 minutes, a clean-up option appears here.
                  </p>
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
                  <option value="meta_ads">Meta Ads</option>
                  <option value="tiktok_ads">TikTok Ads (draft only)</option>
                  <option value="google_ads">Google Ads (draft only)</option>
                  <option value="linkedin_ads">LinkedIn Ads (draft only)</option>
                  <option value="x_ads">X Ads (draft only)</option>
                </select>
              </div>
              <div>
                <label htmlFor="plan-account" className="mb-1 block text-sm font-medium">Ad Account ID</label>
                <input id="plan-account" type="text" required placeholder={channel === "meta_ads" ? "act_123456789" : undefined} className="studio-input" value={accountId} onChange={(e) => setAccountId(e.target.value)} />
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
            {channel === "meta_ads" ? (
              <div className="space-y-3 rounded-lg border p-3" style={{ borderColor: "var(--border-subtle)" }}>
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                  Meta launches need a JPG or PNG creative uploaded in Ads Talk, the Facebook Page the ads run as and, for
                  conversions or leads, the Pixel that records the event.
                </p>
                {(() => {
                  const chosen = findCreative(selectedCreativeId);
                  return !chosen || chosen.mediaType !== "image" || !chosen.r2MediaKey ? (
                    <p role="alert" className="text-xs" style={{ color: "var(--status-danger)" }}>
                      The selected creative is not an image uploaded in Ads Talk, so this plan cannot launch on Meta.
                    </p>
                  ) : null;
                })()}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="plan-page" className="mb-1 block text-sm font-medium">Facebook Page ID</label>
                    <input id="plan-page" type="text" inputMode="numeric" required className="studio-input" value={metaPageId} onChange={(e) => setMetaPageId(e.target.value)} />
                  </div>
                  <div>
                    <label htmlFor="plan-pixel" className="mb-1 block text-sm font-medium">
                      Pixel ID{objective === "conversions" || objective === "leads" ? "" : " (optional)"}
                    </label>
                    <input
                      id="plan-pixel"
                      type="text"
                      inputMode="numeric"
                      required={objective === "conversions" || objective === "leads"}
                      className="studio-input"
                      value={metaPixelId}
                      onChange={(e) => setMetaPixelId(e.target.value)}
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="plan-cta" className="mb-1 block text-sm font-medium">Call to Action</label>
                  <select id="plan-cta" className="studio-input" value={cta} onChange={(e) => setCta(e.target.value)}>
                    {META_CTAS.map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              <p className="text-xs" style={{ color: "var(--accent-orange)" }}>
                Launching on this channel is not available yet. You can draft and review the plan, but approving it will not create anything.
              </p>
            )}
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
