import { describe, expect, it } from "vitest";
import { deleteWorkspaceCompletely, WORKSPACE_SCOPED_TABLES } from "../../src/worker/accounts.ts";
import { createFakeD1, seedUserWithWorkspaces } from "../mcp/d1-fake.ts";

describe("workspace deletion", () => {
  it("removes every workspace-scoped row without relying on foreign key cascades", async () => {
    // node:sqlite leaves foreign_keys OFF, so cascades cannot do the work here.
    const { d1, raw } = await createFakeD1();
    seedUserWithWorkspaces(raw, "usr_1", [
      { id: "ws_gone", name: "Gone" },
      { id: "ws_kept", name: "Kept" },
    ]);
    for (const ws of ["ws_gone", "ws_kept"]) {
      raw
        .prepare(
          `INSERT INTO daily_metrics (id, workspace_id, date, channel, source_type, row_key) VALUES (?, ?, '2026-11-01', 'meta_ads', 'paid', ?)`,
        )
        .run(`met_${ws}`, ws, `k_${ws}`);
      raw
        .prepare(
          `INSERT INTO connections (id, workspace_id, channel, auth_mode, status, account_id, account_name) VALUES (?, ?, 'meta_ads', 'oauth', 'connected', 'act_1', 'A')`,
        )
        .run(`con_${ws}`, ws);
      raw
        .prepare(
          `INSERT INTO audit_logs (id, workspace_id, action, resource_type, resource_id, summary) VALUES (?, ?, 'x', 'y', 'z', 's')`,
        )
        .run(`aud_${ws}`, ws);
    }

    await deleteWorkspaceCompletely({ DB: d1 }, "ws_gone");

    for (const table of [...WORKSPACE_SCOPED_TABLES]) {
      const gone = raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id = 'ws_gone'`).get() as { n: number };
      expect(gone.n, table).toBe(0);
    }
    expect((raw.prepare(`SELECT COUNT(*) AS n FROM workspaces WHERE id = 'ws_gone'`).get() as { n: number }).n).toBe(0);
    expect((raw.prepare(`SELECT COUNT(*) AS n FROM daily_metrics WHERE workspace_id = 'ws_kept'`).get() as { n: number }).n).toBe(1);
    expect((raw.prepare(`SELECT COUNT(*) AS n FROM connections WHERE workspace_id = 'ws_kept'`).get() as { n: number }).n).toBe(1);
  });

  it("covers every table that has a workspace_id column", async () => {
    const { raw } = await createFakeD1();
    const tables = raw
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
      .all() as Array<{ name: string }>;
    const withWorkspace = tables
      .filter((t) => (raw.prepare(`PRAGMA table_info(${t.name})`).all() as Array<{ name: string }>).some((c) => c.name === "workspace_id"))
      .map((t) => t.name)
      .sort();
    expect(withWorkspace.filter((t) => !(WORKSPACE_SCOPED_TABLES as readonly string[]).includes(t))).toEqual([]);
  });
});
