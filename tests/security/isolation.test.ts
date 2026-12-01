import { describe, expect, it } from "vitest";
import { compileCampaignPayload } from "../../src/connectors/campaign-executor.ts";
import { decodeCsvBytes, parseCsvText } from "../../src/connectors/csv-ingester.ts";
import { EnvelopeVault, hashPassword, verifyPassword } from "../../src/core/crypto.ts";
import { composeDashboardFromPrompt, DashboardSpecSchema } from "../../src/core/dashboard-spec.ts";
import { buildApprovalDiff, CampaignSpecSchema, evaluateGuardrails } from "../../src/core/guardrails.ts";
import { deriveMetrics } from "../../src/core/semantic.ts";
import type { GuardrailPolicy } from "../../src/core/types.ts";
import { AccessDeniedError, WorkspaceDB } from "../../src/core/workspace-db.ts";

// Minimal D1 mock simulating workspace_members lookups for structural isolation verification.
function makeMockD1(memberships: Array<{ workspace_id: string; user_id: string; role: string }>) {
  return {
    prepare(sql: string) {
      let bound: unknown[] = [];
      return {
        bind(...args: unknown[]) {
          bound = args;
          return this;
        },
        async first<T>() {
          if (sql.includes("FROM workspace_members")) {
            const [wsId, userId] = bound as [string, string];
            const found = memberships.find((m) => m.workspace_id === wsId && m.user_id === userId);
            return (found ? { role: found.role, id: found.workspace_id } : null) as T | null;
          }
          return null;
        },
        async all<T>() {
          return { results: [] as T[] };
        },
        async run() {
          return { success: true };
        },
      };
    },
  } as unknown as D1Database;
}

describe("Per-Workspace AES-256-GCM Envelope Encryption", () => {
  it("isolates workspace ciphertexts so Workspace B cannot decrypt Workspace A secrets", async () => {
    const vault = new EnvelopeVault("test-master-kek-secret-at-least-32-bytes-long", "v1");
    const dekA = await vault.generateWrappedWorkspaceDek("ws_client_a");
    const dekB = await vault.generateWrappedWorkspaceDek("ws_client_b");

    const secretToken = "EAAG_meta_live_token_secret_12345";
    const cipherA = await vault.encryptForWorkspace(
      "ws_client_a",
      dekA.wrappedDek,
      dekA.kekVersion,
      secretToken,
      "conn:meta_ads:read",
    );

    const decryptedA = await vault.decryptForWorkspace(
      "ws_client_a",
      dekA.wrappedDek,
      dekA.kekVersion,
      cipherA,
      "conn:meta_ads:read",
    );
    expect(decryptedA).toBe(secretToken);

    // Cross-workspace decrypt attempt MUST fail (wrong DEK + AAD mismatch)
    await expect(
      vault.decryptForWorkspace(
        "ws_client_b",
        dekB.wrappedDek,
        dekB.kekVersion,
        cipherA,
        "conn:meta_ads:read",
      ),
    ).rejects.toThrow();

    // Cross-purpose decrypt attempt (read vs write token confusion) MUST fail
    await expect(
      vault.decryptForWorkspace(
        "ws_client_a",
        dekA.wrappedDek,
        dekA.kekVersion,
        cipherA,
        "conn:meta_ads:write",
      ),
    ).rejects.toThrow();
  });

  it("verifies PBKDF2 password hashing accurately", async () => {
    const hash = await hashPassword("StudioPass!2026");
    expect(await verifyPassword("StudioPass!2026", hash)).toBe(true);
    expect(await verifyPassword("WrongPass!2026", hash)).toBe(false);
  });
});

describe("WorkspaceDB Multi-Tenant & MCP Isolation", () => {
  const db = makeMockD1([
    { workspace_id: "ws_alpha", user_id: "usr_alice", role: "owner" },
    { workspace_id: "ws_beta", user_id: "usr_alice", role: "editor" },
    { workspace_id: "ws_beta", user_id: "usr_bob", role: "viewer" },
  ]);

  it("blocks cross-tenant access when a user is not a member of target workspace", async () => {
    await expect(
      WorkspaceDB.open(db, {
        userId: "usr_bob",
        userEmail: "bob@client.example",
        workspaceId: "ws_alpha",
        actorClient: "web",
      }),
    ).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("enforces workspace-pinned MCP OAuth consent even if the user belongs to another workspace", async () => {
    // Alice belongs to BOTH ws_alpha and ws_beta, but pinned this Claude MCP token ONLY to ws_alpha.
    await expect(
      WorkspaceDB.open(db, {
        userId: "usr_alice",
        userEmail: "alice@agency.example",
        workspaceId: "ws_beta",
        actorClient: "mcp:claude",
        allowedWorkspaceIds: ["ws_alpha"],
        mcpScope: "draft",
      }),
    ).rejects.toBeInstanceOf(AccessDeniedError);

    // Same token succeeds for ws_alpha
    const wdb = await WorkspaceDB.open(db, {
      userId: "usr_alice",
      userEmail: "alice@agency.example",
      workspaceId: "ws_alpha",
      actorClient: "mcp:claude",
      allowedWorkspaceIds: ["ws_alpha"],
      mcpScope: "read",
    });
    expect(wdb.workspaceId).toBe("ws_alpha");
    // Read-only MCP scope cannot draft campaigns
    expect(() => wdb.requireMcpWriteDraft()).toThrow(AccessDeniedError);
  });

  it("enforces RBAC role hierarchy and private R2 key prefix ownership", async () => {
    const bobDb = await WorkspaceDB.open(db, {
      userId: "usr_bob",
      userEmail: "bob@client.example",
      workspaceId: "ws_beta",
      actorClient: "web",
    });

    expect(() => bobDb.requireRole("viewer")).not.toThrow();
    expect(() => bobDb.requireRole("editor")).toThrow(AccessDeniedError);
    expect(() => bobDb.requireRole("admin")).toThrow(AccessDeniedError);

    // R2 isolation: blocks other workspace keys and path traversal
    const ownedKey = bobDb.buildR2Key("creatives", "thumb_01.jpg");
    expect(ownedKey).toBe("workspaces/ws_beta/creatives/thumb_01.jpg");
    expect(() => bobDb.assertOwnsR2Key(ownedKey)).not.toThrow();
    expect(() => bobDb.assertOwnsR2Key("workspaces/ws_alpha/creatives/thumb_01.jpg")).toThrow(
      AccessDeniedError,
    );
    expect(() => bobDb.assertOwnsR2Key("workspaces/ws_beta/../ws_alpha/raw/secret.json")).toThrow(
      AccessDeniedError,
    );
  });
});

describe("Campaign Guardrails, PAUSED-First Compilers & Semantic Math", () => {
  const basePolicy: GuardrailPolicy = {
    workspace_id: "ws_alpha",
    max_daily_budget: 250,
    max_budget_change_pct: 25,
    allowed_account_ids: ["act_1001"],
    naming_pattern: "{YYYYQ}_{CHANNEL}_{OBJECTIVE}_{GEO}_{CREATIVE}",
    mandatory_utm_template: "utm_source={channel}&utm_medium=paid_social&utm_campaign={campaign}&utm_content={creative}",
    kill_switch_active: false,
    updated_at: "2026-12-01T00:00:00Z",
  };

  const validSpec = CampaignSpecSchema.parse({
    title: "Q4 Reels UGC Winner",
    channel: "meta_ads",
    accountId: "act_1001",
    objective: "conversions",
    dailyBudget: 150,
    currency: "USD",
    startDate: "2026-12-01",
    targeting: { geos: ["US", "JP"], ageMin: 21, ageMax: 50, placements: ["reels"], audienceType: "broad" },
    creatives: [
      {
        creativeId: "crt_01",
        headline: "Cut wasted ad spend",
        primaryText: "Unified paid and organic creative proofing.",
        cta: "Learn More",
        destinationUrl: "https://ads.gabe.social",
      },
    ],
    utmParams: {
      utm_source: "meta",
      utm_medium: "paid_social",
      utm_campaign: "q4_reels_ugc",
      utm_content: "crt_01",
    },
    executionMode: "official_mcp",
    rationale: "Top organic Reel outperformed median saves by 3.2x.",
  });

  it("enforces spend caps, allowed accounts, kill switch, and PAUSED-by-default compilation", () => {
    const pass = evaluateGuardrails(validSpec, basePolicy);
    expect(pass.passed).toBe(true);
    expect(pass.max7dSpendExposure).toBe(1050);

    const overBudget = evaluateGuardrails({ ...validSpec, dailyBudget: 500 }, basePolicy);
    expect(overBudget.passed).toBe(false);
    expect(overBudget.violations[0]).toContain("exceeds workspace ceiling");

    const killEngaged = evaluateGuardrails(validSpec, { ...basePolicy, kill_switch_active: true });
    expect(killEngaged.passed).toBe(false);
    expect(killEngaged.violations[0]).toContain("Kill Switch");

    const diff = buildApprovalDiff(validSpec);
    expect(diff.initialPlatformStatus).toBe("PAUSED");
    expect(diff.creatives[0]!.finalUrlWithUtms).toContain("utm_campaign=q4_reels_ugc");

    const metaCompiled = compileCampaignPayload(validSpec);
    expect(metaCompiled.initialStatus).toBe("PAUSED");
    expect(metaCompiled.body.status).toBe("PAUSED");

    const tiktokCompiled = compileCampaignPayload({ ...validSpec, channel: "tiktok_ads" });
    expect(tiktokCompiled.body.operation_status).toBe("DISABLE");
  });

  it("computes deterministic semantic KPIs and parses CSVs cleanly", () => {
    const m = deriveMetrics({
      spend: 500,
      impressions: 50_000,
      reach: 30_000,
      clicks: 1000,
      video3sViews: 15_000,
      videoThruplays: 4500,
      conversions: 25,
      revenue: 2500,
      organicLikes: 0,
      organicComments: 0,
      organicShares: 0,
      organicSaves: 0,
      sessions: 900,
      frequency: 1.67,
    });
    expect(m.cpm).toBe(10);
    expect(m.ctr).toBe(2);
    expect(m.cpa).toBe(20);
    expect(m.roas).toBe(5);
    expect(m.hookRate).toBe(30);
    expect(m.holdRate).toBe(30);

    const csvBytes = new TextEncoder().encode("date,spend,revenue,conversions\n2026-12-01,120.50,640,8\n");
    const decoded = decodeCsvBytes(csvBytes);
    expect(decoded.encoding).toBe("utf-8");
    const rows = parseCsvText(decoded.text);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.revenue).toBe("640");

    const dash = DashboardSpecSchema.parse(
      composeDashboardFromPrompt("Compare Meta vs TikTok CPA by placement and UGC creatives"),
    );
    expect(dash.widgets.length).toBeGreaterThanOrEqual(4);
  });
});
