import { describe, expect, it, vi } from "vitest";
import { deleteConnectionsForPlatformUser, deleteR2Prefix, deleteUserAccount } from "../../src/worker/accounts.ts";
import { createD1Shim } from "./d1-shim.ts";

// In-memory R2 with list pagination (limit/cursor) and batch delete.
function fakeR2(keys: string[]) {
  const store = new Set(keys);
  return {
    store,
    async list({ prefix, cursor, limit }: { prefix: string; cursor?: string; limit: number }) {
      const all = [...store].filter((k) => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const page = all.slice(start, start + limit);
      const truncated = start + limit < all.length;
      return { objects: page.map((key) => ({ key })), truncated, cursor: truncated ? String(start + limit) : undefined };
    },
    async delete(k: string | string[]) {
      for (const key of Array.isArray(k) ? k : [k]) store.delete(key);
    },
  };
}

function seed() {
  const { d1, raw } = createD1Shim();
  const exec = (sql: string) => raw.exec(sql);
  exec(`INSERT INTO users (id, email, password_hash, display_name) VALUES
    ('usr_a', 'a@example.com', 'x', 'Alice'), ('usr_b', 'b@example.com', 'x', 'Bob')`);
  exec(`INSERT INTO organizations (id, name, owner_user_id) VALUES ('org_a', 'Alice Org', 'usr_a')`);
  exec(`INSERT INTO workspaces (id, org_id, name, slug, ingest_email_token, wrapped_dek) VALUES
    ('ws_solo', 'org_a', 'Solo', 'solo', 'tok1', 'dek'), ('ws_shared', 'org_a', 'Shared', 'shared', 'tok2', 'dek')`);
  exec(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
    ('ws_solo', 'usr_a', 'owner'), ('ws_shared', 'usr_a', 'owner'), ('ws_shared', 'usr_b', 'owner')`);
  exec(`INSERT INTO sessions (id, token_hash, user_id, expires_at) VALUES ('ses_1', 'h1', 'usr_a', '2999-01-01')`);
  exec(`INSERT INTO mcp_oauth_tokens (id, token_hash, client_id, client_name, user_id, allowed_workspace_ids_json, scope, expires_at)
    VALUES ('mcp_1', 'th', 'c', 'Claude', 'usr_a', '["ws_shared"]', 'read', '2999-01-01')`);
  exec(`INSERT INTO audit_logs (id, workspace_id, actor_user_id, action, resource_type, resource_id, summary)
    VALUES ('aud_0', 'ws_shared', 'usr_a', 'x', 'y', 'z', 'earlier action')`);
  exec(`INSERT INTO connections (id, workspace_id, channel, auth_mode, status, account_id, account_name, encrypted_read_credentials, metadata_json)
    VALUES ('con_1', 'ws_shared', 'meta_ads', 'oauth', 'connected', 'act_1', 'Ad Account', 'enc',
            '{"provider":"meta","platformUserId":"218471"}'),
           ('con_2', 'ws_shared', 'google_ads', 'oauth', 'connected', 'g_1', 'Google', 'enc',
            '{"provider":"google","platformUserId":"218471"}')`);
  return { d1, raw };
}

describe("account deletion", () => {
  it("deletes sole-owner workspaces with their R2 prefix and leaves shared ones with an audit entry", async () => {
    const { d1, raw } = seed();
    const r2 = fakeR2(["workspaces/ws_solo/creatives/a.jpg", "workspaces/ws_solo/raw/b.csv", "workspaces/ws_shared/raw/c.csv"]);
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    const summary = await deleteUserAccount({ DB: d1, STORAGE: r2 as unknown as R2Bucket }, "usr_a");

    expect(summary).toEqual({ deletedWorkspaceIds: ["ws_solo"], leftWorkspaceIds: ["ws_shared"] });
    expect(raw.prepare(`SELECT id FROM workspaces ORDER BY id`).all()).toEqual([{ id: "ws_shared" }]);
    expect([...r2.store]).toEqual(["workspaces/ws_shared/raw/c.csv"]);
    expect(raw.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE user_id = 'usr_a'`).get()).toEqual({ n: 0 });
    expect(raw.prepare(`SELECT COUNT(*) AS n FROM mcp_oauth_tokens WHERE user_id = 'usr_a'`).get()).toEqual({ n: 0 });
    expect(raw.prepare(`SELECT COUNT(*) AS n FROM workspace_members WHERE user_id = 'usr_a'`).get()).toEqual({ n: 0 });

    const audit = raw.prepare(`SELECT action FROM audit_logs WHERE workspace_id = 'ws_shared' ORDER BY created_at`).all();
    expect(audit).toContainEqual({ action: "team.member_account_deleted" });

    const user = raw.prepare(`SELECT email, display_name, password_hash, deleted_at FROM users WHERE id = 'usr_a'`).get() as Record<string, string>;
    expect(user.email).toBe("deleted+usr_a@deleted.invalid");
    expect(user.display_name).toBe("Deleted user");
    expect(user.password_hash).toBe("!");
    expect(user.deleted_at).toBeTruthy();
    // The org that still has a workspace moves to the remaining owner.
    expect(raw.prepare(`SELECT owner_user_id FROM organizations WHERE id = 'org_a'`).get()).toEqual({ owner_user_id: "usr_b" });
  });

  it("purges large R2 prefixes in pages, handing the rest to waitUntil", async () => {
    const keys = Array.from({ length: 2500 }, (_, i) => `workspaces/ws_big/raw/${String(i).padStart(5, "0")}.csv`);
    const r2 = fakeR2([...keys, "workspaces/ws_other/keep.csv"]);
    const pending: Promise<unknown>[] = [];
    const first = await deleteR2Prefix(r2 as unknown as R2Bucket, "workspaces/ws_big/", (p) => pending.push(p));
    expect(first).toBe(1000);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect([...r2.store]).toEqual(["workspaces/ws_other/keep.csv"]);
  });
});

describe("Meta platform-user deletion", () => {
  it("removes only Meta connections for that Meta user and audits it", async () => {
    const { d1, raw } = seed();
    const removed = await deleteConnectionsForPlatformUser(d1, "meta", "218471", "Meta data deletion request");
    expect(removed).toBe(1);
    expect(raw.prepare(`SELECT id FROM connections ORDER BY id`).all()).toEqual([{ id: "con_2" }]);
    expect(raw.prepare(`SELECT action FROM audit_logs WHERE resource_id = 'con_1'`).get()).toEqual({
      action: "connection.removed_by_platform",
    });
    expect(await deleteConnectionsForPlatformUser(d1, "meta", "000", "x")).toBe(0);
  });
});
