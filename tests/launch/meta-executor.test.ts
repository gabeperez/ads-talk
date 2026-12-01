import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toMetaMinorUnits } from "../../src/connectors/adapters/meta-graph.ts";
import {
  activatePlan,
  approvePlan,
  LaunchError,
  pauseAllLaunchedCampaigns,
  pausePlan,
  recoverPlanLaunch,
  type LaunchDeps,
} from "../../src/connectors/campaign-executor.ts";
import { encryptCredentials } from "../../src/connectors/credentials.ts";
import { EnvelopeVault } from "../../src/core/crypto.ts";
import { MIGRATIONS, splitSqlStatements } from "../../src/core/schema-bootstrap.ts";
import type { EnvBindings } from "../../src/core/types.ts";
import { WorkspaceDB } from "../../src/core/workspace-db.ts";

// ---------------------------------------------------------------------------
// D1 stand-in backed by node:sqlite, running the real migrations (including 0005).
// ---------------------------------------------------------------------------
function makeD1(sqlite: DatabaseSync): D1Database {
  const norm = (args: unknown[]) => args.map((a) => (a === undefined ? null : typeof a === "boolean" ? Number(a) : a));
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...next: unknown[]) => stmt(sql, next),
    async first<T>() {
      return ((sqlite.prepare(sql).get(...(norm(args) as never[])) as T | undefined) ?? null) as T | null;
    },
    async all<T>() {
      return { results: sqlite.prepare(sql).all(...(norm(args) as never[])) as T[], success: true, meta: {} };
    },
    async run() {
      const r = sqlite.prepare(sql).run(...(norm(args) as never[]));
      return { success: true, results: [], meta: { changes: Number(r.changes) } };
    },
  });
  return {
    prepare: (sql: string) => stmt(sql),
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;
}

const WS = "ws_launch";
const ACT = "act_1001";
const IMAGE_KEY = `workspaces/${WS}/creatives/crt_img_abc.jpg`;

interface Harness {
  sqlite: DatabaseSync;
  deps: LaunchDeps;
  storage: Map<string, Uint8Array>;
}

async function setup(opts: { writeCreds?: boolean } = {}): Promise<Harness> {
  const sqlite = new DatabaseSync(":memory:");
  for (const m of MIGRATIONS) for (const s of splitSqlStatements(m.sql)) sqlite.exec(s);
  const vault = new EnvelopeVault("test-master-kek-secret-at-least-32-bytes-long", "v1");
  const dek = await vault.generateWrappedWorkspaceDek(WS);
  sqlite.exec(`INSERT INTO users (id, email, password_hash, display_name) VALUES ('usr_admin', 'a@example.com', 'x', 'Admin')`);
  sqlite.exec(`INSERT INTO organizations (id, name, owner_user_id) VALUES ('org_1', 'Org', 'usr_admin')`);
  sqlite
    .prepare(
      `INSERT INTO workspaces (id, org_id, name, slug, ingest_email_token, wrapped_dek, kek_version)
       VALUES (?, 'org_1', 'WS', 'ws', 'tok', ?, ?)`,
    )
    .run(WS, dek.wrappedDek, dek.kekVersion);
  sqlite.exec(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WS}', 'usr_admin', 'admin')`);

  const db = makeD1(sqlite);
  const wdb = await WorkspaceDB.open(db, {
    userId: "usr_admin",
    userEmail: "a@example.com",
    workspaceId: WS,
    actorClient: "test",
  });
  const readCipher = await encryptCredentials(wdb, vault, "meta_ads", "read", { accessToken: "READ_TOKEN" });
  const writeCipher =
    opts.writeCreds === false
      ? null
      : await encryptCredentials(wdb, vault, "meta_ads", "write", { accessToken: "WRITE_TOKEN" });
  sqlite
    .prepare(
      `INSERT INTO connections (id, workspace_id, channel, auth_mode, status, account_id, account_name,
         encrypted_read_credentials, encrypted_write_credentials)
       VALUES ('con_meta', ?, 'meta_ads', 'oauth', 'connected', ?, 'Main', ?, ?)`,
    )
    .run(WS, ACT, readCipher, writeCipher);
  sqlite
    .prepare(
      `INSERT INTO creative_assets (id, workspace_id, channel, source_type, external_id, media_type, title, r2_media_key)
       VALUES ('crt_img_abc', ?, 'meta_ads', 'paid', 'upload_crt_img_abc', 'image', 'Hero', ?)`,
    )
    .run(WS, IMAGE_KEY);

  const storage = new Map<string, Uint8Array>([[IMAGE_KEY, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])]]);
  const r2 = {
    async get(key: string) {
      const bytes = storage.get(key);
      return bytes ? { arrayBuffer: async () => bytes.buffer.slice(0) } : null;
    },
  } as unknown as Pick<R2Bucket, "get">;

  return { sqlite, storage, deps: { wdb, vault, env: {} as EnvBindings, storage: r2 } };
}

function metaSpec(overrides: Record<string, unknown> = {}) {
  return {
    title: "Winter Sale Test",
    channel: "meta_ads",
    accountId: ACT,
    objective: "conversions",
    dailyBudget: 150,
    currency: "USD",
    startDate: "2026-12-01",
    targeting: { geos: ["US", "JP"], ageMin: 21, ageMax: 55, placements: ["automatic"], audienceType: "broad" },
    creatives: [
      {
        creativeId: "crt_img_abc",
        headline: "Cut wasted spend",
        primaryText: "See every channel in one place.",
        cta: "Learn More",
        destinationUrl: "https://example.com/landing",
        imageR2Key: IMAGE_KEY,
      },
    ],
    utmParams: { utm_source: "meta", utm_medium: "paid_social", utm_campaign: "winter_test", utm_content: "crt_img_abc" },
    executionMode: "direct_api",
    meta: { pageId: "555000111", pixelId: "777000222", specialAdCategories: [], advantageAudience: false },
    rationale: "Testing the top creative angle.",
    ...overrides,
  };
}

function insertPlan(
  h: Harness,
  id: string,
  spec: Record<string, unknown>,
  extra: { status?: string; externalCampaignId?: string | null } = {},
) {
  h.sqlite
    .prepare(
      `INSERT INTO campaign_plans (id, workspace_id, title, channel, account_id, status, spec_json, diff_json,
         guardrail_report_json, external_campaign_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, '{}', '{}', ?)`,
    )
    .run(
      id,
      WS,
      String(spec.title),
      String(spec.channel),
      String(spec.accountId),
      extra.status ?? "pending_approval",
      JSON.stringify(spec),
      extra.externalCampaignId ?? null,
    );
}

function planRow(h: Harness, id: string) {
  return h.sqlite.prepare(`SELECT * FROM campaign_plans WHERE id = ?`).get(id) as Record<string, string | null>;
}

// ---------------------------------------------------------------------------
// Fake Marketing API: records every call and keeps campaign status state.
// ---------------------------------------------------------------------------
interface MetaCall {
  method: string;
  path: string;
  params: Record<string, string>;
  auth: string | null;
}

function installFakeMeta(opts: { failOn?: (call: MetaCall) => boolean; accountCurrency?: string } = {}) {
  const calls: MetaCall[] = [];
  const campaigns = new Map<string, { status: string; daily_budget: string }>();
  let seq = 0;
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v26\.0\//, "");
    const method = init?.method ?? "GET";
    const params: Record<string, string> = Object.fromEntries(url.searchParams);
    if (typeof init?.body === "string") Object.assign(params, Object.fromEntries(new URLSearchParams(init.body)));
    const auth = new Headers(init?.headers).get("Authorization");
    const call = { method, path, params, auth };
    calls.push(call);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

    if (opts.failOn?.(call)) {
      return json(
        {
          error: {
            message: "Invalid parameter",
            code: 100,
            error_subcode: 1885183,
            error_user_title: "Ads creative post was created by an app that is in development mode",
            error_user_msg: "It must be in public to create this ad.",
          },
        },
        400,
      );
    }
    if (method === "GET" && path === ACT) return json({ currency: opts.accountCurrency ?? "USD", account_status: 1 });
    if (method === "POST" && path === `${ACT}/campaigns`) {
      const id = `cmp_${++seq}`;
      campaigns.set(id, { status: params.status!, daily_budget: params.daily_budget! });
      return json({ id });
    }
    if (method === "POST" && path === `${ACT}/adsets`) return json({ id: `as_${++seq}` });
    if (method === "POST" && path === `${ACT}/adimages`) return json({ images: { bytes: { hash: "imghash_1", url: "x" } } });
    if (method === "POST" && path === `${ACT}/adcreatives`) return json({ id: `cr_${++seq}` });
    if (method === "POST" && path === `${ACT}/ads`) return json({ id: `ad_${++seq}` });
    if (method === "DELETE") return json({ success: true });
    const camp = campaigns.get(path);
    if (camp && method === "POST") {
      camp.status = params.status!;
      return json({ success: true });
    }
    if (camp && method === "GET") {
      return json({ id: path, status: camp.status, effective_status: camp.status, daily_budget: camp.daily_budget });
    }
    return json({ error: { message: `Unexpected ${method} ${path}`, code: 100 } }, 400);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, campaigns, fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Meta launch on approval", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await setup();
  });

  it("creates campaign PAUSED, ad set, image, creative and ad in order with the write token", async () => {
    const meta = installFakeMeta();
    insertPlan(h, "pln_1", metaSpec());

    const result = await approvePlan({ deps: h.deps, planId: "pln_1", userId: "usr_admin" });

    expect(meta.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `GET ${ACT}`,
      `POST ${ACT}/campaigns`,
      `POST ${ACT}/adsets`,
      `POST ${ACT}/adimages`,
      `POST ${ACT}/adcreatives`,
      `POST ${ACT}/ads`,
      `GET ${result.record.campaignId}`,
    ]);
    expect(meta.calls.every((c) => c.auth === "Bearer WRITE_TOKEN")).toBe(true);

    const [, campaign, adset, image, creative, ad] = meta.calls;
    expect(campaign!.params).toMatchObject({
      objective: "OUTCOME_SALES",
      status: "PAUSED",
      special_ad_categories: "[]",
      daily_budget: "15000",
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    });
    expect(campaign!.params.name).toContain("pln_1");

    expect(adset!.params).toMatchObject({
      status: "ACTIVE",
      billing_event: "IMPRESSIONS",
      optimization_goal: "OFFSITE_CONVERSIONS",
      destination_type: "WEBSITE",
      campaign_id: result.record.campaignId,
    });
    const targeting = JSON.parse(adset!.params.targeting!);
    expect(targeting).toEqual({
      geo_locations: { countries: ["US", "JP"] },
      age_min: 21,
      age_max: 55,
      targeting_automation: { advantage_audience: 0 },
    });
    expect(JSON.parse(adset!.params.promoted_object!)).toEqual({ pixel_id: "777000222", custom_event_type: "PURCHASE" });

    expect(image!.params.bytes).toBe(btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3)));
    const story = JSON.parse(creative!.params.object_story_spec!);
    expect(story.page_id).toBe("555000111");
    expect(story.link_data.image_hash).toBe("imghash_1");
    expect(story.link_data.call_to_action.type).toBe("LEARN_MORE");
    expect(story.link_data.link).toContain("utm_campaign=winter_test");
    expect(story.link_data.link).toContain("utm_source=meta");

    expect(ad!.params.status).toBe("ACTIVE");
    expect(JSON.parse(ad!.params.creative!)).toEqual({ creative_id: result.record.creatives[0]!.creativeId });

    const row = planRow(h, "pln_1");
    expect(row.status).toBe("approved_paused");
    expect(row.external_campaign_id).toBe(result.record.campaignId);
    expect(row.last_platform_status).toBe("PAUSED");
    const execution = JSON.parse(row.execution_json!);
    expect(execution.adSetId).toMatch(/^as_/);
    expect(execution.creatives[0].adId).toMatch(/^ad_/);
    expect(execution.adsManagerUrl).toContain(result.record.campaignId);
  });

  it("sends budgets in the currency's minimum denomination", () => {
    expect(toMetaMinorUnits(150, "USD")).toBe(15000);
    expect(toMetaMinorUnits(12.34, "EUR")).toBe(1234);
    expect(toMetaMinorUnits(5000, "JPY")).toBe(5000);
  });

  it("omits age_max and sends advantage_audience 1 when Advantage+ audience is on", async () => {
    const meta = installFakeMeta();
    insertPlan(
      h,
      "pln_adv",
      metaSpec({ meta: { pageId: "555000111", pixelId: "777000222", specialAdCategories: [], advantageAudience: true } }),
    );
    await approvePlan({ deps: h.deps, planId: "pln_adv", userId: "usr_admin" });
    const targeting = JSON.parse(meta.calls.find((c) => c.path.endsWith("/adsets"))!.params.targeting!);
    expect(targeting.targeting_automation).toEqual({ advantage_audience: 1 });
    expect(targeting.age_max).toBeUndefined();
  });

  it("stops before creating anything when the account currency differs from the plan", async () => {
    const meta = installFakeMeta({ accountCurrency: "JPY" });
    insertPlan(h, "pln_cur", metaSpec());
    await expect(approvePlan({ deps: h.deps, planId: "pln_cur", userId: "usr_admin" })).rejects.toThrow(/bills in JPY/);
    expect(meta.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(planRow(h, "pln_cur").status).toBe("launch_failed");
  });

  it("deletes what it created and surfaces Meta's error when a later step fails", async () => {
    const meta = installFakeMeta({ failOn: (c) => c.method === "POST" && c.path.endsWith("/adcreatives") });
    insertPlan(h, "pln_fail", metaSpec());

    const err = await approvePlan({ deps: h.deps, planId: "pln_fail", userId: "usr_admin" }).catch((e) => e);
    expect(err).toBeInstanceOf(LaunchError);
    expect(err.message).toContain("It must be in public to create this ad.");
    expect(err.message).toContain("Everything created on Meta for this attempt was deleted.");

    const deletes = meta.calls.filter((c) => c.method === "DELETE").map((c) => c.path);
    const campaignId = meta.calls.find((c) => c.path === `${ACT}/campaigns`) && [...meta.campaigns.keys()][0];
    expect(deletes).toEqual([expect.stringMatching(/^as_/), campaignId]);

    const row = planRow(h, "pln_fail");
    expect(row.status).toBe("launch_failed");
    expect(row.external_campaign_id).toBeNull();
    expect(row.last_platform_error).toContain("It must be in public");
    expect(JSON.parse(row.execution_json!).cleanup.failed).toEqual([]);
  });

  it("keeps the campaign ID and blocks re-approval when cleanup itself fails", async () => {
    const meta = installFakeMeta({
      failOn: (c) => (c.method === "POST" && c.path.endsWith("/ads")) || (c.method === "DELETE" && c.path.startsWith("cmp_")),
    });
    insertPlan(h, "pln_dirty", metaSpec());
    await expect(approvePlan({ deps: h.deps, planId: "pln_dirty", userId: "usr_admin" })).rejects.toThrow(
      /Cleanup could not delete cmp_/,
    );
    const row = planRow(h, "pln_dirty");
    expect(row.status).toBe("launch_failed");
    expect(row.external_campaign_id).toMatch(/^cmp_/);
    await expect(approvePlan({ deps: h.deps, planId: "pln_dirty", userId: "usr_admin" })).rejects.toThrow(
      /already has Meta campaign/,
    );
    expect(meta.calls.filter((c) => c.path === `${ACT}/campaigns`)).toHaveLength(1);
  });

  it("rejects approval for channels that cannot launch yet without calling any API", async () => {
    const meta = installFakeMeta();
    insertPlan(h, "pln_google", metaSpec({ channel: "google_ads", meta: undefined }));
    await expect(approvePlan({ deps: h.deps, planId: "pln_google", userId: "usr_admin" })).rejects.toThrow(
      /Launching on google_ads is not available yet/,
    );
    expect(meta.fetchMock).not.toHaveBeenCalled();
    expect(planRow(h, "pln_google").status).toBe("pending_approval");
    expect(planRow(h, "pln_google").external_campaign_id).toBeNull();
  });

  it("creates exactly one campaign when approved twice at the same time", async () => {
    const meta = installFakeMeta();
    insertPlan(h, "pln_race", metaSpec());
    const results = await Promise.allSettled([
      approvePlan({ deps: h.deps, planId: "pln_race", userId: "usr_admin" }),
      approvePlan({ deps: h.deps, planId: "pln_race", userId: "usr_admin" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((rejected.reason as LaunchError).status).toBe(409);

    // A later retry is refused too.
    await expect(approvePlan({ deps: h.deps, planId: "pln_race", userId: "usr_admin" })).rejects.toThrow();
    expect(meta.calls.filter((c) => c.path === `${ACT}/campaigns`)).toHaveLength(1);
    expect(planRow(h, "pln_race").status).toBe("approved_paused");
  });

  it("fails with a reconnect message when the connection has no write credentials", async () => {
    const noWrite = await setup({ writeCreds: false });
    const meta = installFakeMeta();
    insertPlan(noWrite, "pln_nowrite", metaSpec());
    await expect(approvePlan({ deps: noWrite.deps, planId: "pln_nowrite", userId: "usr_admin" })).rejects.toThrow(
      /reconnect Meta.*ads_management/,
    );
    expect(meta.fetchMock).not.toHaveBeenCalled();
    expect(planRow(noWrite, "pln_nowrite").status).toBe("pending_approval");
  });

  it("enforces guardrails at approval time from the live policy", async () => {
    const meta = installFakeMeta();
    insertPlan(h, "pln_big", metaSpec({ dailyBudget: 900 }));
    await expect(approvePlan({ deps: h.deps, planId: "pln_big", userId: "usr_admin" })).rejects.toThrow(
      /exceeds workspace ceiling/,
    );
    h.sqlite.exec(`INSERT INTO guardrail_policies (workspace_id, kill_switch_active) VALUES ('${WS}', 1)`);
    insertPlan(h, "pln_ks", metaSpec());
    await expect(approvePlan({ deps: h.deps, planId: "pln_ks", userId: "usr_admin" })).rejects.toThrow(/Kill Switch/);
    expect(meta.fetchMock).not.toHaveBeenCalled();
  });

  it("recovers a plan stuck in launching by deleting the recorded objects", async () => {
    const meta = installFakeMeta();
    insertPlan(h, "pln_stuck", metaSpec(), { status: "launching", externalCampaignId: "cmp_orphan" });
    h.sqlite
      .prepare(`UPDATE campaign_plans SET execution_json = ?, updated_at = '2026-01-01T00:00:00.000Z' WHERE id = 'pln_stuck'`)
      .run(
        JSON.stringify({
          platform: "meta",
          accountId: ACT,
          campaignName: "x",
          campaignId: "cmp_orphan",
          adSetId: "as_orphan",
          creatives: [],
          adsManagerUrl: null,
          startedAt: "2026-01-01T00:00:00.000Z",
          completedAt: null,
        }),
      );
    const out = await recoverPlanLaunch({ deps: h.deps, planId: "pln_stuck" });
    expect(out.cleanup?.deleted).toEqual(["as_orphan", "cmp_orphan"]);
    expect(meta.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["DELETE as_orphan", "DELETE cmp_orphan"]);
    const row = planRow(h, "pln_stuck");
    expect(row.status).toBe("launch_failed");
    expect(row.external_campaign_id).toBeNull();
  });
});

describe("Activate, pause and kill switch call Meta first", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await setup();
  });

  async function launched(id: string) {
    insertPlan(h, id, metaSpec());
    const r = await approvePlan({ deps: h.deps, planId: id, userId: "usr_admin" });
    return r.record.campaignId!;
  }

  it("activates on Meta, verifies, then updates the DB", async () => {
    const meta = installFakeMeta();
    const cid = await launched("pln_act");
    meta.calls.length = 0;
    const out = await activatePlan({ deps: h.deps, planId: "pln_act", userId: "usr_admin" });
    expect(out.effectiveStatus).toBe("ACTIVE");
    expect(meta.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`GET ${cid}`, `POST ${cid}`, `GET ${cid}`]);
    expect(meta.calls[1]!.params.status).toBe("ACTIVE");
    expect(planRow(h, "pln_act").status).toBe("active");
  });

  it("refuses to activate while the kill switch is on", async () => {
    const meta = installFakeMeta();
    const cid = await launched("pln_act_ks");
    h.sqlite.exec(`INSERT INTO guardrail_policies (workspace_id, kill_switch_active) VALUES ('${WS}', 1)`);
    await expect(activatePlan({ deps: h.deps, planId: "pln_act_ks", userId: "usr_admin" })).rejects.toThrow(/Kill Switch/);
    expect(meta.campaigns.get(cid)!.status).toBe("PAUSED");
    expect(planRow(h, "pln_act_ks").status).toBe("approved_paused");
  });

  it("leaves the status unchanged and records the error when Meta refuses to pause", async () => {
    let failPause = false;
    installFakeMeta({ failOn: (c) => failPause && c.method === "POST" && c.params.status === "PAUSED" });
    await launched("pln_p");
    await activatePlan({ deps: h.deps, planId: "pln_p", userId: "usr_admin" });
    failPause = true;
    await expect(pausePlan({ deps: h.deps, planId: "pln_p" })).rejects.toThrow(/Pause failed/);
    const row = planRow(h, "pln_p");
    expect(row.status).toBe("active");
    expect(row.last_platform_error).toContain("may still be running");
  });

  it("kill switch pauses every launched campaign and reports the one that failed", async () => {
    let failId = "";
    const meta = installFakeMeta({ failOn: (c) => c.method === "POST" && c.path === failId && c.params.status === "PAUSED" });
    const c1 = await launched("pln_k1");
    const c2 = await launched("pln_k2");
    await activatePlan({ deps: h.deps, planId: "pln_k1", userId: "usr_admin" });
    await activatePlan({ deps: h.deps, planId: "pln_k2", userId: "usr_admin" });
    failId = c2;

    const results = await pauseAllLaunchedCampaigns(h.deps);
    expect(results).toHaveLength(2);
    expect(results.find((r) => r.campaignId === c1)).toMatchObject({ ok: true, effectiveStatus: "PAUSED" });
    expect(results.find((r) => r.campaignId === c2)).toMatchObject({ ok: false });
    expect(results.find((r) => r.campaignId === c2)!.error).toContain("It must be in public");

    expect(meta.campaigns.get(c1)!.status).toBe("PAUSED");
    expect(planRow(h, "pln_k1").status).toBe("approved_paused");
    expect(planRow(h, "pln_k2").status).toBe("active");
    expect(planRow(h, "pln_k2").last_platform_error).toContain("Kill switch could not pause");
  });
});
