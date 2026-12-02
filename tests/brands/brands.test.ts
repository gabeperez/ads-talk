import { describe, expect, it } from "vitest";
import {
  applyBrandSuggestions,
  assignBrand,
  BrandNameTakenError,
  brandSuggestionsFor,
  createBrand,
  deleteBrand,
  listBrands,
  updateBrand,
} from "../../src/core/brands.ts";
import { credentialPurpose } from "../../src/connectors/credentials.ts";
import { createId, EnvelopeVault } from "../../src/core/crypto.ts";
import { buildReport } from "../../src/core/report.ts";
import type { EnvBindings } from "../../src/core/types.ts";
import { NotFoundError, WorkspaceDB } from "../../src/core/workspace-db.ts";
import { createWorkspaceFromBrand } from "../../src/worker/brand-workspace.ts";
import { createFakeD1 } from "../mcp/d1-fake.ts";

const WS = "ws_src";
const KEK = "test-master-kek-secret-at-least-32-bytes-long";

async function setup() {
  const { d1, raw } = await createFakeD1();
  const vault = new EnvelopeVault(KEK, "v1");
  const dek = await vault.generateWrappedWorkspaceDek(WS);
  raw.prepare(`INSERT INTO users (id, email, password_hash, display_name) VALUES ('usr_1', 'u@example.com', 'x', 'U')`).run();
  raw.prepare(`INSERT INTO organizations (id, name, owner_user_id) VALUES ('org_1', 'Org', 'usr_1')`).run();
  raw
    .prepare(
      `INSERT INTO workspaces (id, org_id, name, slug, ingest_email_token, wrapped_dek, kek_version, currency, timezone, target_cpa)
       VALUES (?, 'org_1', 'Everything', 'everything', 'tok', ?, ?, 'JPY', 'Asia/Tokyo', 2500)`,
    )
    .run(WS, dek.wrappedDek, dek.kekVersion);
  raw.prepare(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, 'usr_1', 'owner')`).run(WS);
  const wdb = await WorkspaceDB.open(d1, { userId: "usr_1", userEmail: "u@example.com", workspaceId: WS, actorClient: "web" });
  const ws = await wdb.getWorkspace();

  const enc = (channel: string, kind: "read" | "write", token: string) =>
    vault.encryptForWorkspace(ws.id, ws.wrapped_dek, ws.kek_version, JSON.stringify({ accessToken: token }), credentialPurpose(channel as never, kind));
  const conn = async (id: string, channel: string, accountId: string, name: string, opts: { write?: boolean; creds?: boolean; parent?: string } = {}) => {
    raw
      .prepare(
        `INSERT INTO connections (id, workspace_id, channel, auth_mode, status, account_id, account_name, encrypted_read_credentials, encrypted_write_credentials, metadata_json)
         VALUES (?, ?, ?, 'oauth', 'connected', ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        WS,
        channel,
        accountId,
        name,
        opts.creds === false ? null : await enc(channel, "read", `read-${id}`),
        opts.write ? await enc(channel, "write", `write-${id}`) : null,
        JSON.stringify({ currency: "JPY", parentName: opts.parent ?? "Cura Group" }),
      );
  };
  await conn("con_cura_meta", "meta_ads", "act_1", "Cura", { write: true });
  await conn("con_cura_ga4", "ga4", "p1", "Create With Cura - GA4");
  await conn("con_cura_csv", "x_ads", "x1", "Cura X", { creds: false });
  await conn("con_flavas", "ga4", "p2", "Flavas Shopify Store", { parent: "Flavas Foods Inc" });

  const metric = raw.prepare(
    `INSERT INTO daily_metrics (id, workspace_id, date, channel, source_type, account_id, currency, row_key, spend, impressions, clicks)
     VALUES (?, ?, '2026-11-10', ?, 'paid', ?, 'JPY', ?, ?, 1000, 10)`,
  );
  metric.run("m1", WS, "meta_ads", "act_1", "k1", 500);
  metric.run("m2", WS, "ga4", "p2", "k2", 300);

  return { d1, raw, vault, wdb };
}

describe("brand storage", () => {
  it("creates, renames, recolors, assigns and deletes brands", async () => {
    const { wdb } = await setup();
    const cura = await createBrand(wdb, "Cura");
    expect(cura.color).toBe("teal");
    await expect(createBrand(wdb, "cura")).rejects.toBeInstanceOf(BrandNameTakenError);

    await assignBrand(wdb, ["con_cura_meta", "con_cura_ga4"], cura.id);
    let { brands, unassignedConnectionIds } = await listBrands(wdb);
    expect(brands[0]).toMatchObject({ name: "Cura", accountIds: ["act_1", "p1"], channels: ["meta_ads", "ga4"] });
    expect(unassignedConnectionIds.sort()).toEqual(["con_cura_csv", "con_flavas"]);

    const renamed = await updateBrand(wdb, cura.id, { name: "Cura Health", color: "violet" });
    expect(renamed).toMatchObject({ name: "Cura Health", color: "violet" });

    await expect(assignBrand(wdb, ["con_missing"], cura.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(assignBrand(wdb, ["con_flavas"], "brd_missing")).rejects.toBeInstanceOf(NotFoundError);

    await deleteBrand(wdb, cura.id);
    ({ brands, unassignedConnectionIds } = await listBrands(wdb));
    expect(brands).toEqual([]);
    expect(unassignedConnectionIds).toHaveLength(4);
  });

  it("suggests from unassigned accounts and applies groups, reusing an existing brand by name", async () => {
    const { wdb } = await setup();
    const suggestions = await brandSuggestionsFor(wdb);
    const cura = suggestions.find((s) => s.name === "Cura")!;
    expect(cura.connectionIds.sort()).toEqual(["con_cura_csv", "con_cura_ga4", "con_cura_meta"]);
    expect(cura.existingBrandId).toBeNull();

    const existing = await createBrand(wdb, "Flavas");
    const again = await brandSuggestionsFor(wdb);
    expect(again.find((s) => s.connectionIds.includes("con_flavas"))?.existingBrandId).toBe(existing.id);

    const applied = await applyBrandSuggestions(wdb, [
      { name: "Cura", connectionIds: cura.connectionIds },
      { name: "flavas", connectionIds: ["con_flavas"] },
    ]);
    expect(applied.map((b) => b.name).sort()).toEqual(["Cura", "Flavas"]);
    expect((await brandSuggestionsFor(wdb))).toEqual([]);
  });

  it("filters the report by brand and lists brand options with spend", async () => {
    const { wdb } = await setup();
    const cura = await createBrand(wdb, "Cura");
    await assignBrand(wdb, ["con_cura_meta", "con_cura_ga4"], cura.id);
    const deps = { loadLatestSyncRuns: async () => new Map(), hasLiveSync: () => true };
    const base = { startDate: "2026-11-01", endDate: "2026-11-30", compare: "none" as const };

    const all = await buildReport(wdb, base, deps);
    expect(all.totals.spend).toBe(800);
    expect(all.options.brands).toEqual([{ id: cura.id, name: "Cura", color: "teal", accountIds: ["act_1", "p1"], spend: 500 }]);
    const metaOpt = all.options.accounts.find((a) => a.connectionId === "con_cura_meta")!;
    expect(metaOpt).toMatchObject({ brandId: cura.id, brandName: "Cura", parentName: "Cura Group" });

    const curaOnly = await buildReport(wdb, { ...base, brandIds: [cura.id] }, deps);
    expect(curaOnly.totals.spend).toBe(500);
    expect(curaOnly.query.brandIds).toEqual([cura.id]);

    // Intersected with an explicit account selection outside the brand: nothing matches.
    const none = await buildReport(wdb, { ...base, brandIds: [cura.id], accountIds: ["p2"] }, deps);
    expect(none.totals.spend).toBe(0);
  });
});

describe("brand to workspace", () => {
  async function run(mode: "copy" | "move") {
    const h = await setup();
    const cura = await createBrand(h.wdb, "Cura", "orange");
    await assignBrand(h.wdb, ["con_cura_meta", "con_cura_ga4", "con_cura_csv"], cura.id);
    const created: string[] = [];
    // A stub Workflow binding records backfills instead of running them (no network in tests).
    const started: string[] = [];
    const env = {
      DB: h.d1,
      SYNC_WORKFLOW: { create: async ({ id }: { id: string }) => (started.push(id), { id }) },
    } as unknown as EnvBindings;
    const res = await createWorkspaceFromBrand({
      env,
      vault: h.vault,
      source: h.wdb,
      brandId: cura.id,
      request: { mode },
      createWorkspace: async (p) => {
        const id = createId("ws");
        const dek = await h.vault.generateWrappedWorkspaceDek(id);
        h.raw
          .prepare(
            `INSERT INTO workspaces (id, org_id, name, slug, labels_json, ingest_email_token, wrapped_dek, kek_version, currency, timezone, target_cpa)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(id, p.orgId, p.name, id, JSON.stringify(p.labels), `tok_${id}`, dek.wrappedDek, dek.kekVersion, p.currency, p.timezone, p.targetCpa ?? null);
        h.raw.prepare(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, 'usr_1', 'owner')`).run(id);
        created.push(id);
        return { id, name: p.name };
      },
    });
    return { ...h, res, started, curaId: cura.id, newId: created[0]! };
  }

  it("copies the brand's connections with credentials re-encrypted for the new workspace", async () => {
    const { res, raw, vault, d1, newId, wdb, curaId, started } = await run("copy");
    expect(res).toMatchObject({ workspaceName: "Cura", copiedConnections: 3, skippedConnections: [] });
    // Live connections with credentials get a 365-day backfill; the CSV-only one does not.
    expect(res.syncRunIds).toHaveLength(2);
    expect(started.sort()).toEqual([...res.syncRunIds].sort());
    const runs = raw.prepare(`SELECT trigger, start_date, end_date FROM sync_runs WHERE workspace_id = ?`).all(newId);
    expect(runs.every((r) => r.trigger === "backfill")).toBe(true);

    const ws = raw.prepare(`SELECT org_id, currency, timezone, target_cpa, labels_json FROM workspaces WHERE id = ?`).get(newId)!;
    expect(ws).toMatchObject({ org_id: "org_1", currency: "JPY", timezone: "Asia/Tokyo", target_cpa: 2500 });
    expect(JSON.parse(String(ws.labels_json))).toEqual([{ name: "Brand", tone: "teal" }]);

    const target = WorkspaceDB.openSystem(d1, newId, "test");
    const tws = await target.getWorkspace();
    const { brands } = await listBrands(target);
    expect(brands).toHaveLength(1);
    expect(brands[0]).toMatchObject({ name: "Cura", color: "orange" });
    expect(brands[0]!.connectionIds).toHaveLength(3);

    const meta = raw
      .prepare(`SELECT encrypted_read_credentials r, encrypted_write_credentials w, metadata_json FROM connections WHERE workspace_id = ? AND account_id = 'act_1'`)
      .get(newId)!;
    const read = await vault.decryptForWorkspace(tws.id, tws.wrapped_dek, tws.kek_version, String(meta.r), credentialPurpose("meta_ads", "read"));
    const write = await vault.decryptForWorkspace(tws.id, tws.wrapped_dek, tws.kek_version, String(meta.w), credentialPurpose("meta_ads", "write"));
    expect(JSON.parse(read).accessToken).toBe("read-con_cura_meta");
    expect(JSON.parse(write).accessToken).toBe("write-con_cura_meta");
    expect(JSON.parse(String(meta.metadata_json))).toMatchObject({ currency: "JPY", parentName: "Cura Group" });
    // The source workspace's key cannot open the copy.
    const sws = await wdb.getWorkspace();
    await expect(
      vault.decryptForWorkspace(sws.id, sws.wrapped_dek, sws.kek_version, String(meta.r), credentialPurpose("meta_ads", "read")),
    ).rejects.toThrow();

    // Copy leaves the source untouched.
    expect((await listBrands(wdb)).brands.find((b) => b.id === curaId)?.connectionIds).toHaveLength(3);
    expect(raw.prepare(`SELECT COUNT(*) n FROM daily_metrics WHERE workspace_id = ? AND account_id = 'act_1'`).get(WS)!.n).toBe(1);
  });

  it("move removes the brand, its connections and their synced rows from the source", async () => {
    const { res, raw, wdb } = await run("move");
    expect(res.copiedConnections).toBe(3);
    expect((await listBrands(wdb)).brands).toEqual([]);
    const left = raw.prepare(`SELECT account_id FROM connections WHERE workspace_id = ? ORDER BY account_id`).all(WS).map((r) => r.account_id);
    expect(left).toEqual(["p2"]);
    expect(raw.prepare(`SELECT COUNT(*) n FROM daily_metrics WHERE workspace_id = ? AND account_id = 'act_1'`).get(WS)!.n).toBe(0);
    expect(raw.prepare(`SELECT COUNT(*) n FROM daily_metrics WHERE workspace_id = ? AND account_id = 'p2'`).get(WS)!.n).toBe(1);
  });
});
