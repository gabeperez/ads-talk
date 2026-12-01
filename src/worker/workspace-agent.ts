import { DurableObject } from "cloudflare:workers";
import type { EnvBindings } from "../core/types.ts";

// Physically isolated per-workspace Durable Object with its own embedded SQLite storage.
// Holds workspace copilot chat history, morning brief cache, and approval notifications
// so Client A's agent memory can never physically collide with Client B.
export class WorkspaceAgent extends DurableObject<EnvBindings> {
  constructor(ctx: DurableObjectState, env: EnvBindings) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS copilot_messages (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          metadata_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS workspace_alerts (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          detail TEXT NOT NULL,
          acknowledged INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
      `);
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/messages") {
      const rows = this.ctx.storage.sql
        .exec<{
          id: string;
          user_id: string;
          role: string;
          content: string;
          metadata_json: string;
          created_at: string;
        }>("SELECT * FROM copilot_messages ORDER BY created_at ASC LIMIT 80")
        .toArray();
      return Response.json({
        messages: rows.map((r) => ({
          id: r.id,
          userId: r.user_id,
          role: r.role,
          content: r.content,
          metadata: JSON.parse(r.metadata_json || "{}"),
          createdAt: r.created_at,
        })),
      });
    }

    if (request.method === "POST" && url.pathname === "/messages") {
      const body = (await request.json()) as {
        id: string;
        userId: string;
        role: "user" | "assistant";
        content: string;
        metadata?: unknown;
      };
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec(
        `INSERT INTO copilot_messages (id, user_id, role, content, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        body.id,
        body.userId,
        body.role,
        body.content,
        JSON.stringify(body.metadata ?? {}),
        now,
      );
      return Response.json({ ok: true, id: body.id, createdAt: now });
    }

    if (request.method === "POST" && url.pathname === "/alerts") {
      const body = (await request.json()) as {
        id: string;
        kind: string;
        title: string;
        detail: string;
      };
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO workspace_alerts (id, kind, title, detail, acknowledged, created_at)
         VALUES (?, ?, ?, ?, 0, ?)`,
        body.id,
        body.kind,
        body.title,
        body.detail,
        new Date().toISOString(),
      );
      return Response.json({ ok: true });
    }

    if (request.method === "GET" && url.pathname === "/alerts") {
      const rows = this.ctx.storage.sql
        .exec("SELECT * FROM workspace_alerts WHERE acknowledged = 0 ORDER BY created_at DESC LIMIT 20")
        .toArray();
      return Response.json({ alerts: rows });
    }

    if (request.method === "POST" && url.pathname === "/purge") {
      // Workspace deleted: drop all stored chat history and alerts for good.
      for (const ws of this.ctx.getWebSockets()) ws.close(4004, "Workspace deleted");
      await this.ctx.storage.deleteAll();
      return Response.json({ ok: true });
    }

    if (request.method === "POST" && url.pathname === "/revoke-user") {
      const body = (await request.json()) as { userId: string };
      // Close any open WebSockets tagged with the revoked user immediately.
      for (const ws of this.ctx.getWebSockets(body.userId)) {
        ws.close(4003, "Workspace access revoked");
      }
      return Response.json({ ok: true });
    }

    return new Response("Not found", { status: 404 });
  }
}
