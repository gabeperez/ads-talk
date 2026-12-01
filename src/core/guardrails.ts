import { z } from "zod";
import type { GuardrailCheckResult, GuardrailPolicy } from "./types.ts";

// Unified platform-agnostic Campaign Spec DSL.
// LLMs fill this clean schema; deterministic backend compilers translate to Meta/TikTok/Google/LinkedIn/X.
export const CampaignSpecSchema = z.object({
  title: z.string().min(3).max(120),
  channel: z.enum(["meta_ads", "tiktok_ads", "google_ads", "linkedin_ads", "x_ads"]),
  accountId: z.string().min(1),
  objective: z.enum(["conversions", "leads", "traffic", "awareness", "app_installs"]),
  dailyBudget: z.number().positive(),
  previousDailyBudget: z.number().nonnegative().optional(),
  currency: z.string().length(3).default("USD"),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  targeting: z.object({
    geos: z.array(z.string().min(2)).min(1),
    ageMin: z.number().int().min(18).max(65).default(18),
    ageMax: z.number().int().min(18).max(65).default(65),
    placements: z.array(z.string()).default(["automatic"]),
    audienceType: z.enum(["broad", "lookalike", "retargeting", "interest"]).default("broad"),
    notes: z.string().optional(),
  }),
  creatives: z
    .array(
      z.object({
        creativeId: z.string().min(1),
        headline: z.string().min(2).max(120),
        primaryText: z.string().min(2).max(1000),
        cta: z.string().default("Learn More"),
        destinationUrl: z.string().url(),
      }),
    )
    .min(1),
  utmParams: z.object({
    utm_source: z.string().min(1),
    utm_medium: z.string().min(1),
    utm_campaign: z.string().min(1),
    utm_content: z.string().min(1),
  }),
  executionMode: z.enum(["official_mcp", "direct_api"]).default("official_mcp"),
  rationale: z.string().min(5).max(1000),
});

export type CampaignSpec = z.infer<typeof CampaignSpecSchema>;

export function buildStandardCampaignName(spec: CampaignSpec): string {
  const dt = new Date(`${spec.startDate}T00:00:00Z`);
  const quarter = Math.floor(dt.getUTCMonth() / 3) + 1;
  const yyyyq = `${dt.getUTCFullYear()}Q${quarter}`;
  const chan = spec.channel.replace("_ads", "").toUpperCase();
  const obj = spec.objective.toUpperCase();
  const geo = spec.targeting.geos.slice(0, 2).join("-").toUpperCase();
  const cleanTitle = spec.title
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toUpperCase()
    .slice(0, 24);
  return `${yyyyq}_${chan}_${obj}_${geo}_${cleanTitle}`;
}

export function buildEnforcedUtmUrl(destinationUrl: string, utm: CampaignSpec["utmParams"]): string {
  const url = new URL(destinationUrl);
  url.searchParams.set("utm_source", utm.utm_source);
  url.searchParams.set("utm_medium", utm.utm_medium);
  url.searchParams.set("utm_campaign", utm.utm_campaign);
  url.searchParams.set("utm_content", utm.utm_content);
  return url.toString();
}

export function evaluateGuardrails(spec: CampaignSpec, policy: GuardrailPolicy): GuardrailCheckResult {
  const violations: string[] = [];
  const warnings: string[] = [];

  if (policy.kill_switch_active) {
    violations.push("Workspace Kill Switch is active: all campaign launches and edits are blocked.");
  }

  if (spec.dailyBudget > policy.max_daily_budget) {
    violations.push(
      `Daily budget ${spec.dailyBudget} ${spec.currency} exceeds workspace ceiling of ${policy.max_daily_budget}.`,
    );
  }

  if (spec.previousDailyBudget && spec.previousDailyBudget > 0) {
    const pctChange = ((spec.dailyBudget - spec.previousDailyBudget) / spec.previousDailyBudget) * 100;
    if (pctChange > policy.max_budget_change_pct) {
      violations.push(
        `Budget increase of ${pctChange.toFixed(1)}% exceeds max allowed single-edit delta of ${policy.max_budget_change_pct}%.`,
      );
    }
  }

  if (policy.allowed_account_ids.length > 0 && !policy.allowed_account_ids.includes(spec.accountId)) {
    violations.push(`Ad account ${spec.accountId} is not on this workspace's allowed-account list.`);
  }

  if (spec.endDate && spec.endDate < spec.startDate) {
    violations.push("End date cannot be earlier than start date.");
  }

  if (spec.targeting.ageMin > spec.targeting.ageMax) {
    violations.push("Minimum targeting age cannot exceed maximum age.");
  }

  // Mandatory UTM completeness check
  if (
    !spec.utmParams.utm_source ||
    !spec.utmParams.utm_medium ||
    !spec.utmParams.utm_campaign ||
    !spec.utmParams.utm_content
  ) {
    violations.push("All four mandatory UTM parameters (source, medium, campaign, content) are required.");
  }

  if (spec.dailyBudget > policy.max_daily_budget * 0.8 && spec.dailyBudget <= policy.max_daily_budget) {
    warnings.push("Daily budget is above 80% of the workspace daily ceiling.");
  }

  if (spec.channel === "x_ads" || spec.channel === "linkedin_ads") {
    warnings.push(
      `${spec.channel} uses direct API execution; confirm your platform write-tier approval is active before activating.`,
    );
  }

  const max7dSpendExposure = Number((spec.dailyBudget * 7).toFixed(2));

  return {
    passed: violations.length === 0,
    violations,
    warnings,
    max7dSpendExposure,
  };
}

export function buildApprovalDiff(spec: CampaignSpec) {
  const standardizedName = buildStandardCampaignName(spec);
  return {
    standardizedName,
    initialPlatformStatus: "PAUSED" as const,
    requiresSecondConfirmToActivate: true,
    channel: spec.channel,
    accountId: spec.accountId,
    executionPath:
      spec.channel === "meta_ads"
        ? "Official Meta Ads MCP (mcp.facebook.com/ads) with Marketing API fallback"
        : spec.channel === "tiktok_ads"
          ? "Official TikTok for Business MCP (tt-ads-mcp-layer) with Business API fallback"
          : `Direct ${spec.channel} API adapter`,
    budget: {
      daily: spec.dailyBudget,
      previousDaily: spec.previousDailyBudget ?? null,
      currency: spec.currency,
      max7dExposure: Number((spec.dailyBudget * 7).toFixed(2)),
    },
    schedule: {
      startDate: spec.startDate,
      endDate: spec.endDate ?? "Ongoing (until paused)",
    },
    targeting: spec.targeting,
    creatives: spec.creatives.map((c) => ({
      creativeId: c.creativeId,
      headline: c.headline,
      cta: c.cta,
      finalUrlWithUtms: buildEnforcedUtmUrl(c.destinationUrl, spec.utmParams),
    })),
    rationale: spec.rationale,
  };
}
