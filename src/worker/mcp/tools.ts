import { z } from "zod/v4";
import { CONNECTOR_CATALOG } from "../../connectors/base.ts";
import { createId } from "../../core/crypto.ts";
import { composeDashboardFromPrompt, DashboardSpecSchema } from "../../core/dashboard-spec.ts";
import { buildApprovalDiff, CampaignSpecSchema, evaluateGuardrails } from "../../core/guardrails.ts";
import {
  detectThreeDayFatigue,
  explainMetricChange,
  getAudienceBreakdowns,
  getTopCreatives,
  querySemanticMetrics,
} from "../../core/semantic.ts";
import { AccessDeniedError, WorkspaceDB } from "../../core/workspace-db.ts";
import type { VerifiedMcpToken } from "./oauth.ts";

// Tool registry. Each tool's zod schema is the single source of truth: it validates
// arguments and generates the JSON Schema advertised in tools/list.

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date");
const WORKSPACE_ID = z
  .string()
  .min(1, "workspaceId is required")
  .max(100)
  .describe("Workspace id from list_workspaces_and_accounts");

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolContext {
  db: D1Database;
  token: VerifiedMcpToken;
  baseUrl: string;
}

interface ToolDef<S extends z.ZodType> {
  name: string;
  title: string;
  description: string;
  schema: S;
  annotations: ToolAnnotations;
  run: (ctx: ToolContext, args: z.output<S>) => Promise<unknown>;
}

function defineTool<S extends z.ZodType>(def: ToolDef<S>): ToolDef<z.ZodType> {
  return def as unknown as ToolDef<z.ZodType>;
}

const READ_ONLY: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const DRAFT_WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

async function openWorkspace(ctx: ToolContext, workspaceId: string): Promise<WorkspaceDB> {
  // Enforces BOTH the workspace-pinned OAuth grant AND live workspace_members RBAC.
  return WorkspaceDB.open(ctx.db, {
    userId: ctx.token.userId,
    userEmail: ctx.token.userEmail,
    workspaceId,
    actorClient: `mcp:${ctx.token.clientName}`,
    allowedWorkspaceIds: ctx.token.allowedWorkspaceIds,
    mcpScope: ctx.token.scope,
  });
}

export const MCP_TOOLS: Array<ToolDef<z.ZodType>> = [
  defineTool({
    name: "list_workspaces_and_accounts",
    title: "List workspaces and accounts",
    description:
      "List workspaces authorized for this MCP connection along with their labels, currency, and connected channels. Call this first to get workspace ids.",
    schema: z.object({}),
    annotations: { ...READ_ONLY, title: "List workspaces and accounts" },
    run: async (ctx) => {
      const ids = ctx.token.allowedWorkspaceIds;
      if (ids.length === 0) return { scope: ctx.token.scope, workspaces: [] };
      const placeholders = ids.map(() => "?").join(", ");
      const rows = await ctx.db
        .prepare(
          `SELECT w.id, w.name, w.labels_json, w.currency, w.timezone, wm.role
           FROM workspace_members wm
           JOIN workspaces w ON w.id = wm.workspace_id
           WHERE wm.user_id = ? AND w.id IN (${placeholders})`,
        )
        .bind(ctx.token.userId, ...ids)
        .all<{ id: string; name: string; labels_json: string; currency: string; timezone: string; role: string }>();
      const workspaces = [];
      for (const w of rows.results ?? []) {
        const conns = await ctx.db
          .prepare(
            `SELECT id, channel, auth_mode, status, account_id, account_name, last_synced_at
             FROM connections WHERE workspace_id = ?`,
          )
          .bind(w.id)
          .all();
        workspaces.push({
          id: w.id,
          name: w.name,
          labels: JSON.parse(w.labels_json || "[]"),
          currency: w.currency,
          timezone: w.timezone,
          role: w.role,
          connections: conns.results ?? [],
        });
      }
      return { scope: ctx.token.scope, workspaces };
    },
  }),
  defineTool({
    name: "query_metrics",
    title: "Query metrics",
    description:
      "Query verified cross-channel paid, organic, web, and revenue metrics from the semantic layer (never raw SQL).",
    schema: z.object({
      workspaceId: WORKSPACE_ID,
      startDate: DATE,
      endDate: DATE,
      channels: z.array(z.string().max(50)).max(20).optional(),
      sourceTypes: z.array(z.enum(["paid", "organic", "web", "revenue"])).optional(),
      groupBy: z.enum(["date", "channel", "campaign", "creative", "source_type", "none"]).optional(),
    }),
    annotations: { ...READ_ONLY, title: "Query metrics" },
    run: async (ctx, a) =>
      querySemanticMetrics(await openWorkspace(ctx, a.workspaceId), {
        startDate: a.startDate,
        endDate: a.endDate,
        channels: a.channels,
        sourceTypes: a.sourceTypes,
        groupBy: a.groupBy ?? "date",
        limit: 60,
      }),
  }),
  defineTool({
    name: "top_creatives",
    title: "Top creatives",
    description:
      "Rank paid and organic creatives side by side with ROAS, CPA, hook rate, hold rate, fatigue flags, and AI vision tags.",
    schema: z.object({
      workspaceId: WORKSPACE_ID,
      startDate: DATE,
      endDate: DATE,
      sourceType: z.enum(["all", "paid", "organic"]).optional(),
      channel: z.string().max(50).optional(),
      tagFilter: z.string().max(100).optional(),
      sortBy: z.enum(["spend", "roas", "cpa", "hookRate", "ctr", "organicEngagementRate"]).optional(),
    }),
    annotations: { ...READ_ONLY, title: "Top creatives" },
    run: async (ctx, a) =>
      getTopCreatives(await openWorkspace(ctx, a.workspaceId), {
        startDate: a.startDate,
        endDate: a.endDate,
        sourceType: a.sourceType ?? "all",
        channel: a.channel,
        tagFilter: a.tagFilter,
        sortBy: a.sortBy ?? "spend",
      }),
  }),
  defineTool({
    name: "explain_change",
    title: "Explain a metric change",
    description: "Root-cause decomposition of CPA/ROAS shifts across CPM, CTR, and CVR plus top moving campaigns.",
    schema: z.object({
      workspaceId: WORKSPACE_ID,
      currentStart: DATE,
      currentEnd: DATE,
      previousStart: DATE,
      previousEnd: DATE,
      channel: z.string().max(50).optional(),
    }),
    annotations: { ...READ_ONLY, title: "Explain a metric change" },
    run: async (ctx, a) =>
      explainMetricChange(await openWorkspace(ctx, a.workspaceId), {
        currentStart: a.currentStart,
        currentEnd: a.currentEnd,
        previousStart: a.previousStart,
        previousEnd: a.previousEnd,
        channel: a.channel,
      }),
  }),
  defineTool({
    name: "audience_breakdown",
    title: "Audience breakdown",
    description:
      "Platform-reported audience and placement breakdowns (placement, geo, age_gender, targeting, landing_page) with saturation flags.",
    schema: z.object({
      workspaceId: WORKSPACE_ID,
      startDate: DATE,
      endDate: DATE,
      dimensionType: z.enum(["placement", "geo", "age_gender", "targeting", "landing_page"]),
      channel: z.string().max(50).optional(),
    }),
    annotations: { ...READ_ONLY, title: "Audience breakdown" },
    run: async (ctx, a) =>
      getAudienceBreakdowns(await openWorkspace(ctx, a.workspaceId), {
        startDate: a.startDate,
        endDate: a.endDate,
        dimensionType: a.dimensionType,
        channel: a.channel,
      }),
  }),
  defineTool({
    name: "find_boost_candidates",
    title: "Find boost candidates",
    description:
      "Find high-performing organic posts with $0 paid spend that outperform workspace median engagement, plus 3-day creative fatigue alerts.",
    schema: z.object({ workspaceId: WORKSPACE_ID, startDate: DATE, endDate: DATE }),
    annotations: { ...READ_ONLY, title: "Find boost candidates" },
    run: async (ctx, a) => {
      const wdb = await openWorkspace(ctx, a.workspaceId);
      const creatives = await getTopCreatives(wdb, {
        startDate: a.startDate,
        endDate: a.endDate,
        sourceType: "organic",
        sortBy: "organicEngagementRate",
      });
      const fatigued = await detectThreeDayFatigue(wdb, a.endDate);
      return { boostCandidates: creatives.filter((item) => item.boostCandidate), fatigueWatch: fatigued };
    },
  }),
  defineTool({
    name: "render_dashboard",
    title: "Render dashboard",
    description:
      "Generate, validate, and save a live interactive dashboard from a natural-language prompt, returning a shareable URL inside Ads Talk.",
    schema: z.object({
      workspaceId: WORKSPACE_ID,
      prompt: z.string().min(1, "prompt is required").max(2000),
      title: z.string().max(120).optional(),
    }),
    // Saves a new dashboard, so it is not read-only, but it never touches ad accounts.
    annotations: { ...DRAFT_WRITE, title: "Render dashboard" },
    run: async (ctx, a) => {
      const wdb = await openWorkspace(ctx, a.workspaceId);
      const spec = DashboardSpecSchema.parse(composeDashboardFromPrompt(a.prompt));
      if (a.title) spec.title = a.title;
      const id = createId("dsh");
      await wdb.insert("dashboards", {
        id,
        title: spec.title,
        description: spec.description ?? null,
        prompt_source: a.prompt,
        spec_json: JSON.stringify(spec),
        pinned: 0,
        created_by: ctx.token.userId,
      });
      await wdb.logAudit({
        action: "dashboard.generated_mcp",
        resourceType: "dashboard",
        resourceId: id,
        summary: `Generated dynamic dashboard "${spec.title}" via MCP`,
      });
      return { dashboardId: id, title: spec.title, liveUrl: `${ctx.baseUrl}/w/${a.workspaceId}/dashboards?id=${id}`, spec };
    },
  }),
  defineTool({
    name: "draft_campaign",
    title: "Draft campaign plan",
    description:
      "Draft a campaign plan checked against workspace budget caps, naming rules, and UTMs. It lands in the Approval Queue and never spends budget: a person must approve it in Ads Talk. Only meta_ads plans can be launched; other channels are saved as reviewable drafts. Meta plans need spec.meta.pageId, an image per creative (creatives[].imageR2Key from an uploaded creative), and spec.meta.pixelId plus customEventType for conversion or lead objectives. Requires the draft permission.",
    schema: z.object({
      workspaceId: WORKSPACE_ID,
      spec: z
        .record(z.string(), z.unknown())
        .describe(
          "CampaignSpec: title, channel, accountId, objective, dailyBudget, currency, dates, targeting, creatives[] (headline, primaryText, cta, destinationUrl, imageR2Key), utmParams, and for meta_ads a meta object (pageId, pixelId, customEventType, specialAdCategories, advantageAudience)",
        ),
    }),
    annotations: { ...DRAFT_WRITE, title: "Draft campaign plan" },
    run: async (ctx, a) => {
      const wdb = await openWorkspace(ctx, a.workspaceId);
      wdb.requireRole("editor");
      wdb.requireMcpWriteDraft();
      const parsed = CampaignSpecSchema.safeParse(a.spec);
      if (!parsed.success) throw new ToolInputError(formatIssues(parsed.error.issues, "spec"));
      const spec = parsed.data;
      const policy = await wdb.getGuardrailPolicy();
      const guardrails = evaluateGuardrails(spec, policy);
      const diff = buildApprovalDiff(spec);
      const planId = createId("pln");
      const status = guardrails.passed ? "pending_approval" : "draft";
      await wdb.insert("campaign_plans", {
        id: planId,
        title: spec.title,
        channel: spec.channel,
        account_id: spec.accountId,
        status,
        spec_json: JSON.stringify(spec),
        diff_json: JSON.stringify(diff),
        guardrail_report_json: JSON.stringify(guardrails),
        max_7d_spend_exposure: guardrails.max7dSpendExposure,
        drafted_by_user_id: ctx.token.userId,
        drafted_by_client: `mcp:${ctx.token.clientName}`,
      });
      await wdb.logAudit({
        action: "campaign_plan.drafted_mcp",
        resourceType: "campaign_plan",
        resourceId: planId,
        summary: `Drafted ${spec.channel} plan "${spec.title}" (7d max exposure ${guardrails.max7dSpendExposure} ${spec.currency})`,
        payload: { guardrails, status },
      });
      return {
        planId,
        status,
        guardrails,
        approvalUrl: `${ctx.baseUrl}/w/${a.workspaceId}/approvals?plan=${planId}`,
        nextStep: guardrails.passed
          ? "Open the approvalUrl in Ads Talk. A person reviews it and creates it PAUSED on Meta, then activates it in a separate step."
          : "Resolve guardrail violations before queuing for approval.",
      };
    },
  }),
  defineTool({
    name: "request_approval",
    title: "Request approval",
    description:
      "Submit an existing draft campaign plan to the Human Approval Queue and return the direct approval review link. Requires the draft permission.",
    schema: z.object({ workspaceId: WORKSPACE_ID, planId: z.string().min(1, "planId is required").max(100) }),
    annotations: { ...DRAFT_WRITE, idempotentHint: true, title: "Request approval" },
    run: async (ctx, a) => {
      const wdb = await openWorkspace(ctx, a.workspaceId);
      wdb.requireRole("editor");
      wdb.requireMcpWriteDraft();
      const plan = await wdb.first<{ id: string; status: string; spec_json: string }>(
        `SELECT id, status, spec_json FROM campaign_plans WHERE workspace_id = ? AND id = ?`,
        a.planId,
      );
      if (!plan) throw new ToolInputError("Plan not found in this workspace");
      // Only drafts move into the queue. A plan that is launching, live, or finished keeps its
      // status so the approval page never misreports what is running on the ad account.
      if (plan.status === "pending_approval") {
        return { ok: true, planId: a.planId, approvalUrl: `${ctx.baseUrl}/w/${a.workspaceId}/approvals?plan=${a.planId}` };
      }
      if (plan.status !== "draft") {
        throw new ToolInputError(`Plan is ${plan.status}; only draft plans can be submitted for approval`);
      }
      // Re-check against the current policy; the stored report may predate a policy change.
      const spec = CampaignSpecSchema.parse(JSON.parse(plan.spec_json));
      const guard = evaluateGuardrails(spec, await wdb.getGuardrailPolicy());
      if (!guard.passed) return { ok: false, violations: guard.violations };
      await wdb.updateById("campaign_plans", a.planId, {
        status: "pending_approval",
        guardrail_report_json: JSON.stringify(guard),
        updated_at: new Date().toISOString(),
      });
      return { ok: true, planId: a.planId, approvalUrl: `${ctx.baseUrl}/w/${a.workspaceId}/approvals?plan=${a.planId}` };
    },
  }),
  defineTool({
    name: "discover_channel_tools",
    title: "Discover channel tools",
    description:
      "Progressive discovery: inspect supported connectors, official Meta/TikTok MCP write routes, guardrail policies, and recent campaign plan statuses.",
    schema: z.object({ workspaceId: WORKSPACE_ID }),
    annotations: { ...READ_ONLY, title: "Discover channel tools" },
    run: async (ctx, a) => {
      const wdb = await openWorkspace(ctx, a.workspaceId);
      const policy = await wdb.getGuardrailPolicy();
      const recentPlans = await wdb.all(
        `SELECT id, title, channel, status, max_7d_spend_exposure, created_at
         FROM campaign_plans WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 10`,
      );
      return {
        connectors: CONNECTOR_CATALOG.map((c) => ({
          id: c.id,
          name: c.name,
          category: c.category,
          supportsCampaignWrite: c.supportsCampaignWrite,
          officialMcpEndpoint: c.officialMcpEndpoint ?? null,
        })),
        guardrails: policy,
        recentPlans,
      };
    },
  }),
];

const TOOL_INDEX = new Map(MCP_TOOLS.map((t) => [t.name, t]));

function toInputSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export const MCP_TOOL_LIST = MCP_TOOLS.map((t) => ({
  name: t.name,
  title: t.title,
  description: t.description,
  inputSchema: toInputSchema(t.schema),
  annotations: t.annotations,
}));

export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}

export interface CallToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

function formatIssues(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>, prefix?: string): string {
  return issues
    .slice(0, 10)
    .map((i) => {
      const path = [prefix, ...i.path.map(String)].filter(Boolean).join(".");
      return path ? `${path}: ${i.message}` : i.message;
    })
    .join("; ");
}

function errorResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

// Runs a tool and maps every failure to an isError result, as the MCP spec asks:
// tool failures are reported to the model, JSON-RPC errors are for protocol problems.
export async function callMcpTool(ctx: ToolContext, name: string, rawArgs: unknown): Promise<CallToolResult> {
  const tool = TOOL_INDEX.get(name);
  if (!tool) {
    return errorResult(`Unknown tool "${name}". Available tools: ${MCP_TOOLS.map((t) => t.name).join(", ")}.`);
  }
  const parsed = tool.schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return errorResult(`Invalid arguments for ${name}: ${formatIssues(parsed.error.issues)}`);
  }
  try {
    const output = await tool.run(ctx, parsed.data);
    return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }] };
  } catch (err) {
    if (err instanceof AccessDeniedError) return errorResult(`Access denied: ${err.message}`);
    if (err instanceof ToolInputError) return errorResult(`Invalid input: ${err.message}`);
    const issues = (err as { issues?: unknown }).issues;
    if (Array.isArray(issues)) return errorResult(`Invalid input: ${formatIssues(issues)}`);
    console.error(JSON.stringify({ level: "error", message: "mcp_tool_failed", tool: name, error: String(err) }));
    return errorResult(`${name} failed. Try again, or check the workspace in Ads Talk.`);
  }
}
