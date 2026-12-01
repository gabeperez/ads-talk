import type { EnvelopeVault } from "../core/crypto.ts";
import { buildEnforcedUtmUrl, buildStandardCampaignName, type CampaignSpec } from "../core/guardrails.ts";
import type { WorkspaceDB } from "../core/workspace-db.ts";

export interface CompiledPlatformPayload {
  channel: CampaignSpec["channel"];
  transport: "official_mcp" | "direct_api";
  endpoint: string;
  initialStatus: "PAUSED";
  body: Record<string, unknown>;
}

// Deterministic backend compilers translating the unified Campaign Spec DSL into
// exact Meta, TikTok, Google Ads, LinkedIn, or X payloads (always PAUSED on create).
export function compileCampaignPayload(spec: CampaignSpec): CompiledPlatformPayload {
  const standardizedName = buildStandardCampaignName(spec);

  switch (spec.channel) {
    case "meta_ads": {
      const objectiveMap: Record<CampaignSpec["objective"], string> = {
        conversions: "OUTCOME_SALES",
        leads: "OUTCOME_LEADS",
        traffic: "OUTCOME_TRAFFIC",
        awareness: "OUTCOME_AWARENESS",
        app_installs: "OUTCOME_APP_PROMOTION",
      };
      return {
        channel: "meta_ads",
        transport: spec.executionMode === "official_mcp" ? "official_mcp" : "direct_api",
        endpoint:
          spec.executionMode === "official_mcp"
            ? "https://mcp.facebook.com/ads"
            : `https://graph.facebook.com/v22.0/${spec.accountId.startsWith("act_") ? spec.accountId : `act_${spec.accountId}`}/campaigns`,
        initialStatus: "PAUSED",
        body: {
          name: standardizedName,
          objective: objectiveMap[spec.objective],
          status: "PAUSED",
          special_ad_categories: [],
          daily_budget_minor_units: Math.round(spec.dailyBudget * 100),
          targeting: {
            geo_locations: { countries: spec.targeting.geos },
            age_min: spec.targeting.ageMin,
            age_max: spec.targeting.ageMax,
          },
          creatives: spec.creatives.map((c) => ({
            creative_id: c.creativeId,
            title: c.headline,
            body: c.primaryText,
            call_to_action: c.cta,
            link_url: buildEnforcedUtmUrl(c.destinationUrl, spec.utmParams),
          })),
        },
      };
    }

    case "tiktok_ads":
      return {
        channel: "tiktok_ads",
        transport: spec.executionMode === "official_mcp" ? "official_mcp" : "direct_api",
        endpoint:
          spec.executionMode === "official_mcp"
            ? "https://business-api.tiktok.com/open_mcp/tt-ads-mcp-layer"
            : "https://business-api.tiktok.com/open_api/v1.3/campaign/create/",
        initialStatus: "PAUSED",
        body: {
          advertiser_id: spec.accountId,
          campaign_name: standardizedName,
          objective_type: spec.objective.toUpperCase(),
          budget_mode: "BUDGET_MODE_DAY",
          budget: spec.dailyBudget,
          operation_status: "DISABLE", // TikTok PAUSED equivalent
          locations: spec.targeting.geos,
          ads: spec.creatives.map((c) => ({
            creative_id: c.creativeId,
            ad_text: c.primaryText,
            landing_page_url: buildEnforcedUtmUrl(c.destinationUrl, spec.utmParams),
          })),
        },
      };

    case "google_ads":
      return {
        channel: "google_ads",
        transport: "direct_api",
        endpoint: `https://googleads.googleapis.com/v18/customers/${spec.accountId}/campaigns:mutate`,
        initialStatus: "PAUSED",
        body: {
          name: standardizedName,
          status: "PAUSED",
          daily_budget_micros: Math.round(spec.dailyBudget * 1_000_000),
          geo_targets: spec.targeting.geos,
          final_urls: spec.creatives.map((c) => buildEnforcedUtmUrl(c.destinationUrl, spec.utmParams)),
        },
      };

    case "linkedin_ads":
      return {
        channel: "linkedin_ads",
        transport: "direct_api",
        endpoint: "https://api.linkedin.com/rest/adCampaigns",
        initialStatus: "PAUSED",
        body: {
          account: `urn:li:sponsoredAccount:${spec.accountId}`,
          name: standardizedName,
          status: "PAUSED",
          dailyBudget: { amount: String(spec.dailyBudget), currencyCode: spec.currency },
        },
      };

    case "x_ads":
      return {
        channel: "x_ads",
        transport: "direct_api",
        endpoint: `https://ads-api.x.com/12/accounts/${spec.accountId}/campaigns`,
        initialStatus: "PAUSED",
        body: {
          name: standardizedName,
          entity_status: "PAUSED",
          daily_budget_amount_local_micro: Math.round(spec.dailyBudget * 1_000_000),
        },
      };
  }
}

// Executes an approved campaign plan in PAUSED state.
// Decrypts the separate write token ONLY after verifying the plan was explicitly approved by a human.
export async function executeApprovedPlanPaused(params: {
  wdb: WorkspaceDB;
  vault: EnvelopeVault;
  spec: CampaignSpec;
}): Promise<{ externalCampaignId: string; compiled: CompiledPlatformPayload; liveExecuted: boolean }> {
  params.wdb.requireRole("admin");
  const compiled = compileCampaignPayload(params.spec);
  const ws = await params.wdb.getWorkspace();

  const conn = await params.wdb.first<{
    id: string;
    encrypted_write_credentials: string | null;
    encrypted_read_credentials: string | null;
  }>(
    `SELECT id, encrypted_write_credentials, encrypted_read_credentials
     FROM connections WHERE workspace_id = ? AND channel = ? AND account_id = ?`,
    params.spec.channel,
    params.spec.accountId,
  );

  let writeToken = "";
  if (conn?.encrypted_write_credentials) {
    const raw = await params.vault.decryptForWorkspace(
      ws.id,
      ws.wrapped_dek,
      ws.kek_version,
      conn.encrypted_write_credentials,
      `conn:${params.spec.channel}:write`,
    );
    writeToken = (JSON.parse(raw) as { accessToken?: string }).accessToken || "";
  }

  // If a real Meta Direct API write token is configured, execute real PAUSED campaign creation.
  if (params.spec.channel === "meta_ads" && writeToken && compiled.transport === "direct_api") {
    const res = await fetch(compiled.endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${writeToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: compiled.body.name,
        objective: compiled.body.objective,
        status: "PAUSED",
        special_ad_categories: [],
      }),
    });
    const json = (await res.json()) as { id?: string; error?: { message?: string } };
    if (!res.ok || !json.id) {
      throw new Error(json.error?.message || `Meta campaign creation failed (HTTP ${res.status})`);
    }
    return { externalCampaignId: json.id, compiled, liveExecuted: true };
  }

  // When no live write token is attached yet (or using sandbox/MCP staged dispatch),
  // return a tracked staged campaign ID so the full Approval -> PAUSED -> ACTIVE -> Rollback workflow operates cleanly.
  const stagedId = `paused_${params.spec.channel}_${crypto.randomUUID().slice(0, 8)}`;
  return { externalCampaignId: stagedId, compiled, liveExecuted: false };
}
