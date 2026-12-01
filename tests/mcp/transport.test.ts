import { describe, expect, it } from "vitest";
import { dispatchJsonRpc, LATEST_PROTOCOL_VERSION } from "../../src/worker/mcp/transport.ts";
import { BASE, connect, rpc, setup } from "./harness.ts";

const noTools = { callTool: async () => ({ content: [{ type: "text" as const, text: "unused" }] }) };

async function callJson(res: Response) {
  return (await res.json()) as {
    id?: unknown;
    result?: Record<string, unknown> & { content?: Array<{ text: string }>; isError?: boolean };
    error?: { code: number; message: string };
  };
}

describe("JSON-RPC dispatch (pure)", () => {
  it("accepts notifications and client responses without a body", async () => {
    expect(await dispatchJsonRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, noTools)).toEqual({ kind: "accepted" });
    expect(await dispatchJsonRpc({ jsonrpc: "2.0", id: 9, result: {} }, noTools)).toEqual({ kind: "accepted" });
  });

  it("negotiates the protocol version", async () => {
    const echo = await dispatchJsonRpc(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } },
      noTools,
    );
    expect(echo.kind === "response" && (echo.body as { result: { protocolVersion: string } }).result.protocolVersion).toBe(
      "2025-06-18",
    );
    const fallback = await dispatchJsonRpc(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } },
      noTools,
    );
    expect(
      fallback.kind === "response" && (fallback.body as { result: { protocolVersion: string } }).result.protocolVersion,
    ).toBe(LATEST_PROTOCOL_VERSION);
  });

  it("rejects batches and malformed messages", async () => {
    const batch = await dispatchJsonRpc([{ jsonrpc: "2.0", id: 1, method: "ping" }], noTools);
    expect(batch.kind === "response" && batch.status).toBe(400);
    const bad = await dispatchJsonRpc({ id: 1, method: "ping" }, noTools);
    expect(bad.kind === "response" && bad.status).toBe(400);
    const unknown = await dispatchJsonRpc({ jsonrpc: "2.0", id: 1, method: "resources/list" }, noTools);
    expect(unknown.kind === "response" && "error" in unknown.body && unknown.body.error.code).toBe(-32601);
  });
});

describe("Streamable HTTP /mcp", () => {
  it("returns 401 with resource_metadata when unauthenticated", async () => {
    const h = await setup();
    const res = await h.request("/mcp", { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
    );
    const bad = await rpc(h, "adstalk_mcp_bogus", { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("answers a notification with 202 and no body", async () => {
    const h = await setup();
    const { accessToken } = await connect(h);
    const res = await rpc(h, accessToken, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
  });

  it("supports initialize and ping", async () => {
    const h = await setup();
    const { accessToken } = await connect(h);
    const init = await callJson(
      await rpc(h, accessToken, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } },
      }),
    );
    expect(init.result?.protocolVersion).toBe("2025-11-25");
    expect(init.result?.capabilities).toEqual({ tools: { listChanged: false } });
    const ping = await callJson(await rpc(h, accessToken, { jsonrpc: "2.0", id: "p", method: "ping" }));
    expect(ping).toEqual({ jsonrpc: "2.0", id: "p", result: {} });
  });

  it("rejects batches, parse errors and unsupported protocol headers with 400", async () => {
    const h = await setup();
    const { accessToken } = await connect(h);
    expect((await rpc(h, accessToken, [{ jsonrpc: "2.0", id: 1, method: "ping" }])).status).toBe(400);
    const parse = await rpc(h, accessToken, "{not json");
    expect(parse.status).toBe(400);
    expect((await callJson(parse)).error?.code).toBe(-32700);
    const ver = await rpc(h, accessToken, { jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-protocol-version": "2020-01-01" });
    expect(ver.status).toBe(400);
  });

  it("returns 405 for GET and DELETE", async () => {
    const h = await setup();
    expect((await h.request("/mcp")).status).toBe(405);
    expect((await h.request("/mcp", { method: "DELETE" })).status).toBe(405);
  });

  it("lists tools with annotations and generated input schemas", async () => {
    const h = await setup();
    const { accessToken } = await connect(h);
    const out = await callJson(await rpc(h, accessToken, { jsonrpc: "2.0", id: 1, method: "tools/list" }));
    const tools = out.result?.tools as Array<{ name: string; annotations: Record<string, boolean>; inputSchema: Record<string, unknown> }>;
    expect(tools).toHaveLength(10);
    const query = tools.find((t) => t.name === "query_metrics")!;
    expect(query.annotations.readOnlyHint).toBe(true);
    expect(query.inputSchema.type).toBe("object");
    expect(query.inputSchema.required).toEqual(["workspaceId", "startDate", "endDate"]);
    expect(tools.find((t) => t.name === "draft_campaign")!.annotations.readOnlyHint).toBe(false);
  });

  it("returns isError for an unknown tool", async () => {
    const h = await setup();
    const { accessToken } = await connect(h);
    const out = await callJson(
      await rpc(h, accessToken, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "drop_tables", arguments: {} } }),
    );
    expect(out.error).toBeUndefined();
    expect(out.result?.isError).toBe(true);
    expect(out.result?.content?.[0]?.text).toContain('Unknown tool "drop_tables"');
  });

  it("returns isError with readable messages for invalid arguments", async () => {
    const h = await setup();
    const { accessToken } = await connect(h);
    const out = await callJson(
      await rpc(h, accessToken, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "query_metrics", arguments: { workspaceId: "ws_a", startDate: "May 1" } },
      }),
    );
    expect(out.result?.isError).toBe(true);
    const text = out.result?.content?.[0]?.text ?? "";
    expect(text).toContain("startDate: Use a YYYY-MM-DD date");
    expect(text).toContain("endDate");
  });

  it("denies a workspace outside the grant even if the user is a member", async () => {
    const h = await setup();
    const { accessToken } = await connect(h, { workspaceIds: ["ws_a"] });
    const out = await callJson(
      await rpc(h, accessToken, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "discover_channel_tools", arguments: { workspaceId: "ws_b" } },
      }),
    );
    expect(out.result?.isError).toBe(true);
    expect(out.result?.content?.[0]?.text).toContain("Access denied");

    const list = await callJson(
      await rpc(h, accessToken, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_workspaces_and_accounts", arguments: {} },
      }),
    );
    const payload = JSON.parse(list.result?.content?.[0]?.text ?? "{}") as { workspaces: Array<{ id: string }> };
    expect(payload.workspaces.map((w) => w.id)).toEqual(["ws_a"]);
  });

  it("blocks draft tools on a read-only grant", async () => {
    const h = await setup();
    const { accessToken } = await connect(h, { scope: "read" });
    const out = await callJson(
      await rpc(h, accessToken, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "request_approval", arguments: { workspaceId: "ws_a", planId: "pln_1" } },
      }),
    );
    expect(out.result?.isError).toBe(true);
    expect(out.result?.content?.[0]?.text).toContain("read-only");
  });

  it("refuses to move a launched plan back into the approval queue", async () => {
    const h = await setup();
    const { accessToken } = await connect(h, { scope: "draft" });
    h.raw
      .prepare(
        `INSERT INTO campaign_plans (id, workspace_id, title, channel, account_id, status, spec_json, diff_json, guardrail_report_json)
         VALUES ('pln_live', 'ws_a', 'Live plan', 'meta_ads', 'act_1', 'active', '{}', '{}', '{"passed":true,"violations":[]}')`,
      )
      .run();
    const out = await callJson(
      await rpc(h, accessToken, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "request_approval", arguments: { workspaceId: "ws_a", planId: "pln_live" } },
      }),
    );
    expect(out.result?.isError).toBe(true);
    expect(out.result?.content?.[0]?.text).toContain("only draft plans");
    const row = h.raw.prepare(`SELECT status FROM campaign_plans WHERE id = 'pln_live'`).get() as { status: string };
    expect(row.status).toBe("active");
  });
});
