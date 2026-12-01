import { z } from "zod";
import type { GuardrailCheckResult, GuardrailPolicy } from "./types.ts";

// Channels where an approval really creates objects on the ad account. Every other
// channel can be drafted and reviewed, but approval is refused (see campaign-executor.ts).
export const LAUNCHABLE_CHANNELS = ["meta_ads"] as const;

export function isLaunchableChannel(channel: string): boolean {
  return (LAUNCHABLE_CHANNELS as readonly string[]).includes(channel);
}

// Meta call_to_action.type values offered for website link ads.
export const META_CTA_TYPES = [
  "LEARN_MORE",
  "SHOP_NOW",
  "SIGN_UP",
  "SUBSCRIBE",
  "DOWNLOAD",
  "GET_OFFER",
  "GET_QUOTE",
  "ORDER_NOW",
  "APPLY_NOW",
  "BOOK_NOW",
  "CONTACT_US",
  "BUY_NOW",
  "WATCH_MORE",
  "GET_STARTED",
] as const;
export type MetaCtaType = (typeof META_CTA_TYPES)[number];

// "Learn More" / "learn_more" / "LEARN_MORE" all map to LEARN_MORE; anything else is null.
export function toMetaCtaType(cta: string): MetaCtaType | null {
  const norm = cta.trim().toUpperCase().replace(/[\s-]+/g, "_");
  return (META_CTA_TYPES as readonly string[]).includes(norm) ? (norm as MetaCtaType) : null;
}

// Standard pixel events usable as promoted_object.custom_event_type.
export const META_CUSTOM_EVENT_TYPES = [
  "PURCHASE",
  "LEAD",
  "COMPLETE_REGISTRATION",
  "ADD_TO_CART",
  "INITIATED_CHECKOUT",
  "CONTENT_VIEW",
  "SEARCH",
  "CONTACT",
  "SUBMIT_APPLICATION",
  "SUBSCRIBE",
  "START_TRIAL",
] as const;

export const META_SPECIAL_AD_CATEGORIES = [
  "FINANCIAL_PRODUCTS_SERVICES",
  "CREDIT",
  "EMPLOYMENT",
  "HOUSING",
  "ISSUES_ELECTIONS_POLITICS",
  "ONLINE_GAMBLING_AND_GAMING",
] as const;

// Objectives that optimize for a pixel event and therefore need a promoted_object.
export function metaObjectiveNeedsPixel(objective: string): boolean {
  return objective === "conversions" || objective === "leads";
}

const MetaLaunchSchema = z.object({
  // Facebook Page the ads run as (object_story_spec.page_id).
  pageId: z.string().regex(/^\d+$/, "Meta Page ID must be numeric"),
  // Required for conversions and leads objectives.
  pixelId: z.string().regex(/^\d+$/, "Meta Pixel ID must be numeric").optional(),
  // Defaults to PURCHASE for conversions and LEAD for leads.
  customEventType: z.enum(META_CUSTOM_EVENT_TYPES).optional(),
  specialAdCategories: z.array(z.enum(META_SPECIAL_AD_CATEGORIES)).default([]),
  // false (0) keeps the approved age and geo targeting as hard limits. true (1) lets Meta expand
  // the audience; Meta then fixes age_max at 65 and only accepts age_min between 18 and 25.
  advantageAudience: z.boolean().default(false),
});

// Unified platform-agnostic Campaign Spec DSL.
// LLMs fill this clean schema; deterministic backend compilers translate it for each platform.
export const CampaignSpecSchema = z
  .object({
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
          // R2 key of an image uploaded in Ads Talk (POST /creatives/upload). Required for Meta launches.
          imageR2Key: z.string().min(1).optional(),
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
    // Meta-only launch settings. Required when channel is meta_ads.
    meta: MetaLaunchSchema.optional(),
    rationale: z.string().min(5).max(1000),
  })
  .superRefine((spec, ctx) => {
    if (spec.channel !== "meta_ads") return;
    if (spec.objective === "app_installs") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["objective"],
        message: "app_installs is not supported for Meta launches yet. Use conversions, leads, traffic or awareness.",
      });
    }
    if (!spec.meta) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["meta"],
        message: "Meta launches need meta.pageId (the Facebook Page the ads run as).",
      });
    } else if (metaObjectiveNeedsPixel(spec.objective) && !spec.meta.pixelId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["meta", "pixelId"],
        message: `Meta ${spec.objective} campaigns optimize for a website event and need meta.pixelId.`,
      });
    }
    if (spec.meta?.advantageAudience && spec.targeting.ageMin > 25) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targeting", "ageMin"],
        message: "With Advantage+ audience on, Meta only accepts a minimum age between 18 and 25.",
      });
    }
    if (spec.targeting.audienceType !== "broad") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targeting", "audienceType"],
        message: "Meta launches currently support broad targeting only (countries and age range).",
      });
    }
    if (spec.targeting.placements.some((p) => p !== "automatic")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targeting", "placements"],
        message: "Meta launches currently use automatic placements only.",
      });
    }
    spec.creatives.forEach((c, i) => {
      if (!c.imageR2Key) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["creatives", i, "imageR2Key"],
          message: "Meta launches need an image uploaded in Ads Talk for every creative (imageR2Key).",
        });
      }
      if (!toMetaCtaType(c.cta)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["creatives", i, "cta"],
          message: `CTA "${c.cta}" is not a supported Meta call to action. Use one of: ${META_CTA_TYPES.join(", ")}.`,
        });
      }
    });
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

  const normAccount = (id: string) => id.trim().replace(/^act_/, "");
  if (
    policy.allowed_account_ids.length > 0 &&
    !policy.allowed_account_ids.map(normAccount).includes(normAccount(spec.accountId))
  ) {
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

  if (!isLaunchableChannel(spec.channel)) {
    warnings.push(
      `Launching on ${spec.channel} is not available yet. This plan can be reviewed, but approving it will not create anything on the ad account.`,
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
    launchable: isLaunchableChannel(spec.channel),
    executionPath: isLaunchableChannel(spec.channel)
      ? "Meta Marketing API: campaign created PAUSED, then ad set, creatives and ads"
      : `Draft only: launching on ${spec.channel} is not available yet`,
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
    meta: spec.meta ?? null,
    creatives: spec.creatives.map((c) => ({
      creativeId: c.creativeId,
      headline: c.headline,
      cta: c.cta,
      imageR2Key: c.imageR2Key ?? null,
      finalUrlWithUtms: buildEnforcedUtmUrl(c.destinationUrl, spec.utmParams),
    })),
    rationale: spec.rationale,
  };
}
