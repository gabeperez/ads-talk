import type { EnvelopeVault } from "../core/crypto.ts";
import {
  buildEnforcedUtmUrl,
  buildStandardCampaignName,
  CampaignSpecSchema,
  evaluateGuardrails,
  isLaunchableChannel,
  metaObjectiveNeedsPixel,
  toMetaCtaType,
  type CampaignSpec,
} from "../core/guardrails.ts";
import type { EnvBindings, GuardrailPolicy } from "../core/types.ts";
import { NotFoundError, type WorkspaceDB } from "../core/workspace-db.ts";
import {
  fromMetaMinorUnits,
  metaActId,
  metaAdsManagerCampaignUrl,
  MetaApiError,
  metaRequest,
  toMetaMinorUnits,
} from "./adapters/meta-graph.ts";
import { loadFreshCredentials } from "./credentials.ts";

// Real campaign execution. Meta is the only channel that launches in this release:
// approval creates a PAUSED campaign plus ad set, creatives and ads through the Marketing API,
// and activate / pause / kill switch change the campaign status on Meta before our DB.
// Every other channel is draft only and approval is refused.

export class LaunchError extends Error {
  readonly status: number;
  readonly details?: unknown;
  constructor(message: string, status = 400, details?: unknown) {
    super(message);
    this.name = "LaunchError";
    this.status = status;
    this.details = details;
  }
}

export interface LaunchDeps {
  wdb: WorkspaceDB;
  vault: EnvelopeVault;
  env: EnvBindings;
  storage: Pick<R2Bucket, "get">;
}

export interface MetaCreativeExecution {
  specCreativeId: string;
  imageR2Key: string;
  imageHash: string | null;
  creativeId: string | null;
  adId: string | null;
}

export interface MetaExecutionRecord {
  platform: "meta";
  accountId: string;
  campaignName: string;
  campaignId: string | null;
  adSetId: string | null;
  creatives: MetaCreativeExecution[];
  adsManagerUrl: string | null;
  startedAt: string;
  completedAt: string | null;
  cleanup?: {
    attemptedAt: string;
    deleted: string[];
    failed: Array<{ id: string; error: string }>;
  };
}

interface PlanRow {
  id: string;
  title: string;
  channel: string;
  account_id: string;
  status: string;
  spec_json: string;
  external_campaign_id: string | null;
  execution_json: string | null;
  updated_at: string;
}

interface CampaignReadback {
  id?: string;
  status?: string;
  effective_status?: string;
  daily_budget?: string;
}

export const STALE_LAUNCH_MS = 5 * 60 * 1000;

const OBJECTIVE_MAP: Record<Exclude<CampaignSpec["objective"], "app_installs">, string> = {
  conversions: "OUTCOME_SALES",
  leads: "OUTCOME_LEADS",
  traffic: "OUTCOME_TRAFFIC",
  awareness: "OUTCOME_AWARENESS",
};

const OPTIMIZATION_GOAL: Record<Exclude<CampaignSpec["objective"], "app_installs">, string> = {
  conversions: "OFFSITE_CONVERSIONS",
  leads: "OFFSITE_CONVERSIONS",
  traffic: "LANDING_PAGE_VIEWS",
  awareness: "REACH",
};

const DEFAULT_EVENT: Partial<Record<CampaignSpec["objective"], string>> = {
  conversions: "PURCHASE",
  leads: "LEAD",
};

const META_IMAGE_TYPES = /\.(jpe?g|png)$/i;

function nowIso(): string {
  return new Date().toISOString();
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function loadPlan(wdb: WorkspaceDB, planId: string): Promise<PlanRow> {
  const plan = await wdb.first<PlanRow>(
    `SELECT id, title, channel, account_id, status, spec_json, external_campaign_id, execution_json, updated_at
     FROM campaign_plans WHERE workspace_id = ? AND id = ?`,
    planId,
  );
  if (!plan) throw new NotFoundError("Campaign plan not found");
  return plan;
}

function parseExecution(plan: PlanRow): MetaExecutionRecord | null {
  if (!plan.execution_json) return null;
  try {
    return JSON.parse(plan.execution_json) as MetaExecutionRecord;
  } catch {
    return null;
  }
}

export function draftOnlyMessage(channel: string): string {
  return `Launching on ${channel} is not available yet. Ads Talk only launches Meta campaigns in this release, so this plan can be reviewed but not approved.`;
}

function parseSpecForLaunch(plan: PlanRow): CampaignSpec {
  const parsed = CampaignSpecSchema.safeParse(JSON.parse(plan.spec_json));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => i.message);
    throw new LaunchError(`This plan is missing what Meta needs to launch it: ${issues.join(" ")}`, 400, { issues });
  }
  return parsed.data;
}

function assertGuardrails(spec: CampaignSpec, policy: GuardrailPolicy): void {
  const report = evaluateGuardrails(spec, policy);
  if (!report.passed) {
    throw new LaunchError(`Guardrail check failed: ${report.violations.join(" ")}`, 400, {
      violations: report.violations,
    });
  }
}

// Decrypts the connection's WRITE token for this ad account. Read tokens are never used to write.
export async function loadMetaWriteToken(deps: LaunchDeps, accountId: string): Promise<string> {
  const act = metaActId(accountId);
  const reconnect = `An admin must reconnect Meta in Connections and grant the ads_management permission, then try again.`;
  const conn = await deps.wdb.first<{ id: string; encrypted_write_credentials: string | null }>(
    `SELECT id, encrypted_write_credentials FROM connections
     WHERE workspace_id = ? AND channel = 'meta_ads' AND account_id IN (?, ?)`,
    act,
    act.slice(4),
  );
  if (!conn) {
    throw new LaunchError(`Meta ad account ${act} is not connected to this workspace. ${reconnect}`, 400);
  }
  if (!conn.encrypted_write_credentials) {
    throw new LaunchError(`Ads Talk has no write access to Meta ad account ${act}. ${reconnect}`, 400);
  }
  try {
    const creds = await loadFreshCredentials({
      wdb: deps.wdb,
      vault: deps.vault,
      env: deps.env,
      connectionId: conn.id,
      channel: "meta_ads",
      kind: "write",
      ciphertext: conn.encrypted_write_credentials,
    });
    if (!creds.accessToken) throw new Error("no access token stored");
    return creds.accessToken;
  } catch (err) {
    throw new LaunchError(`Meta write access for ${act} is unusable (${errorMessage(err)}). ${reconnect}`, 400);
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

// Loads every creative image before anything is created on Meta, so a missing or foreign
// file fails the launch with nothing to clean up.
async function loadCreativeImages(deps: LaunchDeps, spec: CampaignSpec): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const c of spec.creatives) {
    const key = c.imageR2Key;
    if (!key) throw new LaunchError(`Creative ${c.creativeId} has no uploaded image.`);
    if (out.has(key)) continue;
    deps.wdb.assertOwnsR2Key(key);
    const asset = await deps.wdb.first<{ id: string; media_type: string }>(
      `SELECT id, media_type FROM creative_assets WHERE workspace_id = ? AND r2_media_key = ?`,
      key,
    );
    if (!asset) {
      throw new LaunchError(`Creative image ${key} was not uploaded in Ads Talk. Upload it on the Creatives page first.`);
    }
    if (asset.media_type !== "image" || !META_IMAGE_TYPES.test(key)) {
      throw new LaunchError(`Creative ${c.creativeId} must be a JPG or PNG image for Meta launches.`);
    }
    const obj = await deps.storage.get(key);
    if (!obj) throw new LaunchError(`Creative image ${key} is missing from storage. Upload it again.`);
    out.set(key, bytesToBase64(new Uint8Array(await obj.arrayBuffer())));
  }
  return out;
}

function adSetTiming(spec: CampaignSpec): { start_time?: string; end_time?: string } {
  const today = nowIso().slice(0, 10);
  const timing: { start_time?: string; end_time?: string } = {};
  // A start date of today or earlier starts delivery when the campaign is activated.
  if (spec.startDate > today) timing.start_time = `${spec.startDate} 00:00:00+00:00`;
  if (spec.endDate) timing.end_time = `${spec.endDate} 23:59:59+00:00`;
  return timing;
}

async function readCampaign(token: string, campaignId: string): Promise<CampaignReadback> {
  return metaRequest<CampaignReadback>("GET", campaignId, token, {
    fields: "id,status,effective_status,daily_budget",
  });
}

// Creates campaign (PAUSED) -> ad set -> creatives (image upload first) -> ads, in that order.
// onProgress persists each created ID before the next call so a crash can be cleaned up.
export async function launchMetaCampaign(params: {
  deps: LaunchDeps;
  spec: CampaignSpec;
  planId: string;
  token: string;
  onProgress: (record: MetaExecutionRecord) => Promise<void>;
}): Promise<{ record: MetaExecutionRecord; readback: CampaignReadback }> {
  const { deps, spec, token } = params;
  if (spec.channel !== "meta_ads" || !spec.meta) throw new LaunchError(draftOnlyMessage(spec.channel));
  if (spec.objective === "app_installs") {
    throw new LaunchError("app_installs is not supported for Meta launches yet.");
  }
  const meta = spec.meta;
  const act = metaActId(spec.accountId);

  // Preflight: the budget is sent in the account's currency, so the plan currency must match.
  const account = await metaRequest<{ currency?: string; account_status?: number }>("GET", act, token, {
    fields: "currency,account_status",
  });
  if (account.account_status !== undefined && account.account_status !== 1) {
    throw new LaunchError(
      `Meta ad account ${act} is not active (account_status ${account.account_status}). Fix it in Meta Business Settings first.`,
    );
  }
  if (account.currency && account.currency.toUpperCase() !== spec.currency.toUpperCase()) {
    throw new LaunchError(
      `Meta ad account ${act} bills in ${account.currency}, but this plan's budget is in ${spec.currency}. Redraft the plan in ${account.currency}.`,
    );
  }
  const images = await loadCreativeImages(deps, spec);

  const record: MetaExecutionRecord = {
    platform: "meta",
    accountId: act,
    // The plan ID in the name lets an admin find any orphan in Ads Manager.
    campaignName: `${buildStandardCampaignName(spec)}_${params.planId}`,
    campaignId: null,
    adSetId: null,
    creatives: spec.creatives.map((c) => ({
      specCreativeId: c.creativeId,
      imageR2Key: c.imageR2Key ?? "",
      imageHash: null,
      creativeId: null,
      adId: null,
    })),
    adsManagerUrl: null,
    startedAt: nowIso(),
    completedAt: null,
  };

  const campaign = await metaRequest<{ id: string }>("POST", `${act}/campaigns`, token, {
    name: record.campaignName,
    objective: OBJECTIVE_MAP[spec.objective],
    status: "PAUSED",
    special_ad_categories: meta.specialAdCategories,
    special_ad_category_country: meta.specialAdCategories.length > 0 ? spec.targeting.geos : undefined,
    daily_budget: toMetaMinorUnits(spec.dailyBudget, spec.currency),
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
  });
  record.campaignId = campaign.id;
  record.adsManagerUrl = metaAdsManagerCampaignUrl(act, campaign.id);
  await params.onProgress(record);

  const needsPixel = metaObjectiveNeedsPixel(spec.objective);
  const adSet = await metaRequest<{ id: string }>("POST", `${act}/adsets`, token, {
    name: `${record.campaignName}_AS1`,
    campaign_id: campaign.id,
    // The campaign is PAUSED, which gates delivery until a human activates it.
    status: "ACTIVE",
    billing_event: "IMPRESSIONS",
    optimization_goal: OPTIMIZATION_GOAL[spec.objective],
    destination_type: spec.objective === "awareness" ? undefined : "WEBSITE",
    promoted_object: needsPixel
      ? { pixel_id: meta.pixelId, custom_event_type: meta.customEventType ?? DEFAULT_EVENT[spec.objective] }
      : spec.objective === "awareness"
        ? { page_id: meta.pageId }
        : undefined,
    targeting: {
      geo_locations: { countries: spec.targeting.geos.map((g) => g.toUpperCase()) },
      age_min: spec.targeting.ageMin,
      // Meta rejects age_max when Advantage+ audience is on (it is fixed at 65).
      age_max: meta.advantageAudience ? undefined : spec.targeting.ageMax,
      // Required explicitly since v23.
      targeting_automation: { advantage_audience: meta.advantageAudience ? 1 : 0 },
    },
    ...adSetTiming(spec),
  });
  record.adSetId = adSet.id;
  await params.onProgress(record);

  for (const [i, c] of spec.creatives.entries()) {
    const slot = record.creatives[i]!;
    const upload = await metaRequest<{ images?: Record<string, { hash?: string }> }>(
      "POST",
      `${act}/adimages`,
      token,
      { bytes: images.get(c.imageR2Key ?? "") },
    );
    const hash = Object.values(upload.images ?? {})[0]?.hash;
    if (!hash) throw new LaunchError(`Meta did not return an image hash for creative ${c.creativeId}.`, 502);
    slot.imageHash = hash;

    const link = buildEnforcedUtmUrl(c.destinationUrl, spec.utmParams);
    const creative = await metaRequest<{ id: string }>("POST", `${act}/adcreatives`, token, {
      name: `${record.campaignName}_CR${i + 1}`,
      object_story_spec: {
        page_id: meta.pageId,
        link_data: {
          link,
          message: c.primaryText,
          name: c.headline,
          image_hash: hash,
          call_to_action: { type: toMetaCtaType(c.cta) ?? "LEARN_MORE", value: { link } },
        },
      },
    });
    slot.creativeId = creative.id;
    await params.onProgress(record);
  }

  for (const [i, slot] of record.creatives.entries()) {
    const ad = await metaRequest<{ id: string }>("POST", `${act}/ads`, token, {
      name: `${record.campaignName}_AD${i + 1}`,
      adset_id: adSet.id,
      creative: { creative_id: slot.creativeId },
      status: "ACTIVE",
    });
    slot.adId = ad.id;
    await params.onProgress(record);
  }

  const readback = await readCampaign(token, campaign.id);
  if (readback.status !== "PAUSED") {
    throw new LaunchError(
      `Meta reports the new campaign as ${readback.status ?? "unknown"} instead of PAUSED, so the launch was undone.`,
      502,
    );
  }
  record.completedAt = nowIso();
  return { record, readback };
}

// Deletes everything a failed launch created, children first. Deleting the campaign should
// cascade, but ads and the ad set are deleted explicitly so nothing depends on that, and
// creatives live at the account level so they always need their own delete.
export async function cleanupMetaLaunch(token: string, record: MetaExecutionRecord): Promise<MetaExecutionRecord> {
  const deleted: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  const targets = [
    ...record.creatives.map((c) => c.adId),
    record.adSetId,
    record.campaignId,
    ...record.creatives.map((c) => c.creativeId),
  ].filter((id): id is string => Boolean(id));
  for (const id of targets) {
    try {
      await metaRequest("DELETE", id, token);
      deleted.push(id);
    } catch (err) {
      failed.push({ id, error: errorMessage(err) });
    }
  }
  return { ...record, cleanup: { attemptedAt: nowIso(), deleted, failed } };
}

function launchFailureMessage(cause: string, cleaned: MetaExecutionRecord | null): string {
  if (!cleaned || !cleaned.cleanup) return cause;
  const { failed, deleted } = cleaned.cleanup;
  if (failed.length === 0) {
    return deleted.length > 0
      ? `${cause} Everything created on Meta for this attempt was deleted.`
      : cause;
  }
  return `${cause} Cleanup could not delete ${failed.map((f) => f.id).join(", ")} on Meta. The campaign was created PAUSED, but delete it in Ads Manager or use "Clean up" here.`;
}

// Persists a failed or recovered launch. The external campaign ID is kept only when cleanup
// left the campaign behind, so the kill switch can still reach it and re-approval stays blocked.
async function recordLaunchFailure(
  wdb: WorkspaceDB,
  planId: string,
  message: string,
  record: MetaExecutionRecord | null,
): Promise<void> {
  const campaignLeft =
    record?.campaignId && !(record.cleanup?.deleted ?? []).includes(record.campaignId) ? record.campaignId : null;
  const now = nowIso();
  await wdb.updateById("campaign_plans", planId, {
    status: "launch_failed",
    external_campaign_id: campaignLeft,
    execution_json: record ? JSON.stringify(record) : null,
    last_platform_error: message,
    last_platform_checked_at: now,
    updated_at: now,
  });
}

// Step 1 of the 2-step launch. Creates the Meta campaign PAUSED with its ad set, creatives and ads.
export async function approvePlan(params: {
  deps: LaunchDeps;
  planId: string;
  userId: string | null;
}): Promise<{ status: "approved_paused"; record: MetaExecutionRecord; effectiveStatus: string | null }> {
  const { deps, planId } = params;
  const { wdb } = deps;
  wdb.requireRole("admin");
  const plan = await loadPlan(wdb, planId);

  if (!isLaunchableChannel(plan.channel)) throw new LaunchError(draftOnlyMessage(plan.channel), 400);
  if (!["pending_approval", "launch_failed"].includes(plan.status) || plan.external_campaign_id) {
    throw new LaunchError(
      plan.external_campaign_id
        ? `This plan already has Meta campaign ${plan.external_campaign_id}. It cannot be approved again.`
        : `This plan is ${plan.status.replace(/_/g, " ")} and cannot be approved.`,
      409,
    );
  }

  const spec = parseSpecForLaunch(plan);
  assertGuardrails(spec, await wdb.getGuardrailPolicy());
  const token = await loadMetaWriteToken(deps, spec.accountId);

  // Claim the plan atomically. A second approval (double click, two admins, a retry) finds no
  // matching row and stops here, before any Meta call.
  const claimed = await wdb.all<{ id: string }>(
    `UPDATE campaign_plans
     SET status = 'launching', last_platform_error = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE workspace_id = ? AND id = ? AND status IN ('pending_approval', 'launch_failed') AND external_campaign_id IS NULL
     RETURNING id`,
    planId,
  );
  if (claimed.length !== 1) {
    throw new LaunchError("This plan is already being launched or was approved by someone else.", 409);
  }

  let latest: MetaExecutionRecord | null = null;
  const persist = async (record: MetaExecutionRecord) => {
    latest = structuredClone(record);
    await wdb.updateById("campaign_plans", planId, {
      execution_json: JSON.stringify(record),
      external_campaign_id: record.campaignId,
      updated_at: nowIso(),
    });
  };

  try {
    const { record, readback } = await launchMetaCampaign({ deps, spec, planId, token, onProgress: persist });
    const now = nowIso();
    await wdb.updateById("campaign_plans", planId, {
      status: "approved_paused",
      approved_by_user_id: params.userId,
      approved_at: now,
      external_campaign_id: record.campaignId,
      execution_json: JSON.stringify(record),
      last_platform_status: readback.effective_status ?? readback.status ?? null,
      last_platform_error: null,
      last_platform_checked_at: now,
      updated_at: now,
    });
    await wdb.logAudit({
      action: "campaign_plan.approved_paused",
      resourceType: "campaign_plan",
      resourceId: planId,
      summary: `Approved "${plan.title}" and created Meta campaign ${record.campaignId} PAUSED`,
      payload: { execution: record, effectiveStatus: readback.effective_status ?? null },
      previousState: { status: plan.status },
    });
    return { status: "approved_paused", record, effectiveStatus: readback.effective_status ?? null };
  } catch (err) {
    const cause = errorMessage(err);
    const failedRecord = latest as MetaExecutionRecord | null;
    let cleaned: MetaExecutionRecord | null = failedRecord;
    if (failedRecord && (failedRecord.campaignId || failedRecord.creatives.some((c) => c.creativeId))) {
      cleaned = await cleanupMetaLaunch(token, failedRecord);
    }
    const message = launchFailureMessage(cause, cleaned);
    await recordLaunchFailure(wdb, planId, message, cleaned);
    await wdb.logAudit({
      action: "campaign_plan.launch_failed",
      resourceType: "campaign_plan",
      resourceId: planId,
      summary: `Meta launch failed for "${plan.title}": ${message}`.slice(0, 500),
      payload: { execution: cleaned },
      previousState: { status: plan.status },
    });
    throw new LaunchError(message, err instanceof LaunchError ? err.status : 502);
  }
}

// Recovers a plan stuck in 'launching' (the request died mid-launch) or a failed launch whose
// cleanup left objects on Meta: deletes whatever was recorded, then marks it launch_failed.
export async function recoverPlanLaunch(params: { deps: LaunchDeps; planId: string }): Promise<{
  status: "launch_failed";
  cleanup: MetaExecutionRecord["cleanup"] | null;
}> {
  const { deps, planId } = params;
  const { wdb } = deps;
  wdb.requireRole("admin");
  const plan = await loadPlan(wdb, planId);
  const staleBefore = new Date(Date.now() - STALE_LAUNCH_MS).toISOString();

  const claimed = await wdb.all<{ id: string }>(
    `UPDATE campaign_plans SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE workspace_id = ? AND id = ?
       AND ((status = 'launching' AND updated_at < ?) OR (status = 'launch_failed' AND external_campaign_id IS NOT NULL))
     RETURNING id`,
    planId,
    staleBefore,
  );
  if (claimed.length !== 1) {
    throw new LaunchError(
      plan.status === "launching"
        ? "This launch started less than 5 minutes ago and may still be running. Try again in a few minutes."
        : "There is nothing to clean up for this plan.",
      409,
    );
  }

  const record = parseExecution(plan);
  let cleaned: MetaExecutionRecord | null = record;
  if (record && (record.campaignId || record.creatives.some((c) => c.creativeId))) {
    const token = await loadMetaWriteToken(deps, plan.account_id);
    cleaned = await cleanupMetaLaunch(token, record);
  }
  const failed = cleaned?.cleanup?.failed ?? [];
  const message =
    failed.length > 0
      ? `Cleanup could not delete ${failed.map((f) => f.id).join(", ")} on Meta: ${failed[0]!.error}`
      : "The interrupted launch was cleaned up. Nothing from it remains on Meta. Approve again to retry.";
  await recordLaunchFailure(wdb, planId, message, cleaned);
  await wdb.logAudit({
    action: "campaign_plan.launch_recovered",
    resourceType: "campaign_plan",
    resourceId: planId,
    summary: `Recovered launch for "${plan.title}": ${message}`.slice(0, 500),
    payload: { execution: cleaned },
    previousState: { status: plan.status },
  });
  return { status: "launch_failed", cleanup: cleaned?.cleanup ?? null };
}

async function setCampaignStatus(
  token: string,
  campaignId: string,
  status: "ACTIVE" | "PAUSED",
): Promise<CampaignReadback> {
  await metaRequest("POST", campaignId, token, { status });
  const readback = await readCampaign(token, campaignId);
  if (readback.status !== status) {
    throw new LaunchError(
      `Meta still reports campaign ${campaignId} as ${readback.status ?? "unknown"} after setting it to ${status}.`,
      502,
    );
  }
  return readback;
}

async function recordPlatformError(wdb: WorkspaceDB, planId: string, message: string): Promise<void> {
  const now = nowIso();
  await wdb.updateById("campaign_plans", planId, {
    last_platform_error: message,
    last_platform_checked_at: now,
    updated_at: now,
  });
}

function requireLaunchedMetaPlan(plan: PlanRow): string {
  if (!isLaunchableChannel(plan.channel)) throw new LaunchError(draftOnlyMessage(plan.channel), 400);
  if (!plan.external_campaign_id) {
    throw new LaunchError("This plan has no campaign on Meta. Approve it first.", 409);
  }
  return plan.external_campaign_id;
}

// Step 2: a second human confirmation sets the Meta campaign ACTIVE.
export async function activatePlan(params: {
  deps: LaunchDeps;
  planId: string;
  userId: string | null;
}): Promise<{ status: "active"; effectiveStatus: string | null }> {
  const { deps, planId } = params;
  const { wdb } = deps;
  wdb.requireRole("admin");
  const plan = await loadPlan(wdb, planId);
  const campaignId = requireLaunchedMetaPlan(plan);
  if (plan.status !== "approved_paused") {
    throw new LaunchError(`Only a paused, approved plan can be activated. This plan is ${plan.status.replace(/_/g, " ")}.`, 409);
  }

  const spec = parseSpecForLaunch(plan);
  const policy = await wdb.getGuardrailPolicy();
  assertGuardrails(spec, policy);
  const token = await loadMetaWriteToken(deps, plan.account_id);

  try {
    // Someone may have changed the budget in Ads Manager since approval: check the live value.
    const live = await readCampaign(token, campaignId);
    if (live.daily_budget !== undefined) {
      const liveDaily = fromMetaMinorUnits(Number(live.daily_budget), spec.currency);
      if (liveDaily > policy.max_daily_budget) {
        throw new LaunchError(
          `The live Meta daily budget is ${liveDaily} ${spec.currency}, above the workspace ceiling of ${policy.max_daily_budget}. Lower it in Ads Manager first.`,
        );
      }
      const changePct = ((liveDaily - spec.dailyBudget) / spec.dailyBudget) * 100;
      if (changePct > policy.max_budget_change_pct) {
        throw new LaunchError(
          `The live Meta daily budget (${liveDaily} ${spec.currency}) is ${changePct.toFixed(1)}% above the approved ${spec.dailyBudget} ${spec.currency}, over the ${policy.max_budget_change_pct}% limit.`,
        );
      }
    }

    let readback = await setCampaignStatus(token, campaignId, "ACTIVE");

    // The kill switch may have been engaged while we were activating. If so, undo it.
    if ((await wdb.getGuardrailPolicy()).kill_switch_active) {
      readback = await setCampaignStatus(token, campaignId, "PAUSED");
      throw new LaunchError("The kill switch was engaged during activation, so the campaign was paused again.", 409);
    }

    const now = nowIso();
    await wdb.updateById("campaign_plans", planId, {
      status: "active",
      activated_by_user_id: params.userId,
      activated_at: now,
      last_platform_status: readback.effective_status ?? readback.status ?? null,
      last_platform_error: null,
      last_platform_checked_at: now,
      updated_at: now,
    });
    await wdb.logAudit({
      action: "campaign_plan.activated",
      resourceType: "campaign_plan",
      resourceId: planId,
      summary: `Activated Meta campaign ${campaignId} for "${plan.title}" (${spec.dailyBudget} ${spec.currency}/day)`,
      payload: { effectiveStatus: readback.effective_status ?? null },
      previousState: { status: plan.status },
    });
    return { status: "active", effectiveStatus: readback.effective_status ?? null };
  } catch (err) {
    const message = `Activation failed: ${errorMessage(err)}`;
    await recordPlatformError(wdb, planId, message);
    throw new LaunchError(message, err instanceof LaunchError ? err.status : 502);
  }
}

// Pauses the Meta campaign. The DB status changes only after Meta confirms PAUSED.
export async function pausePlan(params: { deps: LaunchDeps; planId: string }): Promise<{
  status: "approved_paused";
  effectiveStatus: string | null;
}> {
  const { deps, planId } = params;
  const { wdb } = deps;
  wdb.requireRole("admin");
  const plan = await loadPlan(wdb, planId);
  const campaignId = requireLaunchedMetaPlan(plan);
  if (!["active", "approved_paused"].includes(plan.status)) {
    throw new LaunchError(`This plan is ${plan.status.replace(/_/g, " ")} and cannot be paused here.`, 409);
  }
  try {
    const token = await loadMetaWriteToken(deps, plan.account_id);
    const readback = await setCampaignStatus(token, campaignId, "PAUSED");
    const now = nowIso();
    await wdb.updateById("campaign_plans", planId, {
      status: "approved_paused",
      last_platform_status: readback.effective_status ?? readback.status ?? null,
      last_platform_error: null,
      last_platform_checked_at: now,
      updated_at: now,
    });
    await wdb.logAudit({
      action: "campaign_plan.paused",
      resourceType: "campaign_plan",
      resourceId: planId,
      summary: `Paused Meta campaign ${campaignId} for "${plan.title}"`,
      previousState: { status: plan.status },
    });
    return { status: "approved_paused", effectiveStatus: readback.effective_status ?? null };
  } catch (err) {
    const message = `Pause failed. The campaign may still be running on Meta: ${errorMessage(err)}`;
    await recordPlatformError(wdb, planId, message);
    throw new LaunchError(message, err instanceof LaunchError ? err.status : 502);
  }
}

export interface KillSwitchResult {
  planId: string;
  title: string;
  campaignId: string;
  ok: boolean;
  effectiveStatus: string | null;
  error: string | null;
}

// Pauses every campaign this workspace created through Ads Talk, one at a time, and reports
// each outcome. One failure never stops the rest.
export async function pauseAllLaunchedCampaigns(deps: LaunchDeps): Promise<KillSwitchResult[]> {
  const { wdb } = deps;
  wdb.requireRole("admin");
  const plans = await wdb.all<PlanRow>(
    `SELECT id, title, channel, account_id, status, spec_json, external_campaign_id, execution_json, updated_at
     FROM campaign_plans
     WHERE workspace_id = ? AND channel = 'meta_ads' AND external_campaign_id IS NOT NULL
     ORDER BY created_at ASC`,
  );
  const tokens = new Map<string, Promise<string>>();
  const results: KillSwitchResult[] = [];

  for (const plan of plans) {
    const campaignId = plan.external_campaign_id!;
    try {
      const act = metaActId(plan.account_id);
      if (!tokens.has(act)) tokens.set(act, loadMetaWriteToken(deps, act));
      const token = await tokens.get(act)!;
      const readback = await setCampaignStatus(token, campaignId, "PAUSED");
      const now = nowIso();
      await wdb.updateById("campaign_plans", plan.id, {
        status: plan.status === "active" ? "approved_paused" : plan.status,
        last_platform_status: readback.effective_status ?? readback.status ?? null,
        last_platform_error: null,
        last_platform_checked_at: now,
        updated_at: now,
      });
      results.push({
        planId: plan.id,
        title: plan.title,
        campaignId,
        ok: true,
        effectiveStatus: readback.effective_status ?? null,
        error: null,
      });
    } catch (err) {
      const message = errorMessage(err);
      await recordPlatformError(
        wdb,
        plan.id,
        `Kill switch could not pause this campaign. It may still be spending: ${message}`,
      );
      results.push({ planId: plan.id, title: plan.title, campaignId, ok: false, effectiveStatus: null, error: message });
    }
  }
  return results;
}

export function isMetaAuthError(err: unknown): boolean {
  return err instanceof MetaApiError && err.isAuthError;
}
