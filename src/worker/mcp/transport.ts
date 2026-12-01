import type { Context } from "hono";
import type { EnvBindings } from "../../core/types.ts";
import { getBaseUrl, mcpResourceUrl, protectedResourceMetadataUrl, verifyMcpBearer, type VerifiedMcpToken } from "./oauth.ts";
import { callMcpTool, type CallToolResult, MCP_TOOL_LIST } from "./tools.ts";

// Streamable HTTP transport, stateless JSON responses (no SSE, no sessions).
// Targets protocol revision 2025-11-25 and negotiates down to older revisions.

export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export const SERVER_INFO = { name: "ads-talk-mcp", title: "Ads Talk", version: "1.1.0" };

const SERVER_INSTRUCTIONS =
  "Ads Talk exposes marketing analytics for the workspaces the user granted. Call list_workspaces_and_accounts first to get workspace ids. Campaign tools only create drafts that a human approves inside Ads Talk.";

type JsonRpcId = string | number;

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId | null; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId | null; error: { code: number; message: string; data?: unknown } };

export type DispatchOutcome =
  | { kind: "accepted" } // notification or client response: HTTP 202, empty body
  | { kind: "response"; status: number; body: JsonRpcResponse };

export const JSONRPC = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export interface DispatchDeps {
  callTool: (name: string, args: unknown) => Promise<CallToolResult>;
}

function rpcError(id: JsonRpcId | null, code: number, message: string, status = 200): DispatchOutcome {
  return { kind: "response", status, body: { jsonrpc: "2.0", id, error: { code, message } } };
}

function rpcResult(id: JsonRpcId, result: unknown): DispatchOutcome {
  return { kind: "response", status: 200, body: { jsonrpc: "2.0", id, result } };
}

export function negotiateProtocolVersion(requested: unknown): string {
  return typeof requested === "string" && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : LATEST_PROTOCOL_VERSION;
}

function isValidId(id: unknown): id is JsonRpcId {
  return typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
}

// Pure JSON-RPC dispatcher: takes the parsed body, returns what to send. No HTTP or auth here.
export async function dispatchJsonRpc(message: unknown, deps: DispatchDeps): Promise<DispatchOutcome> {
  if (Array.isArray(message)) {
    // JSON-RPC batching was removed in protocol revision 2025-06-18.
    return rpcError(null, JSONRPC.INVALID_REQUEST, "Batch requests are not supported; send one JSON-RPC message per request", 400);
  }
  if (!message || typeof message !== "object") {
    return rpcError(null, JSONRPC.INVALID_REQUEST, "Request body must be a JSON-RPC object", 400);
  }
  const msg = message as Record<string, unknown>;
  if (msg.jsonrpc !== "2.0") {
    return rpcError(isValidId(msg.id) ? msg.id : null, JSONRPC.INVALID_REQUEST, 'jsonrpc must be "2.0"', 400);
  }

  const hasMethod = typeof msg.method === "string";
  // A client response to a server request (we never send any) or a notification: accept.
  if (!hasMethod && ("result" in msg || "error" in msg)) return { kind: "accepted" };
  if (!hasMethod) return rpcError(isValidId(msg.id) ? msg.id : null, JSONRPC.INVALID_REQUEST, "Missing method", 400);
  if (!("id" in msg)) return { kind: "accepted" };
  if (!isValidId(msg.id)) return rpcError(null, JSONRPC.INVALID_REQUEST, "id must be a string or number", 400);

  const id = msg.id;
  const method = msg.method as string;
  const params = msg.params;
  if (params !== undefined && (params === null || typeof params !== "object" || Array.isArray(params))) {
    return rpcError(id, JSONRPC.INVALID_PARAMS, "params must be an object");
  }
  const p = (params ?? {}) as Record<string, unknown>;

  switch (method) {
    case "initialize":
      return rpcResult(id, {
        protocolVersion: negotiateProtocolVersion(p.protocolVersion),
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
      });
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: MCP_TOOL_LIST });
    case "tools/call": {
      if (typeof p.name !== "string" || p.name.length === 0) {
        return rpcError(id, JSONRPC.INVALID_PARAMS, "params.name must be a tool name");
      }
      if (p.arguments !== undefined && (p.arguments === null || typeof p.arguments !== "object" || Array.isArray(p.arguments))) {
        return rpcError(id, JSONRPC.INVALID_PARAMS, "params.arguments must be an object");
      }
      try {
        return rpcResult(id, await deps.callTool(p.name, p.arguments ?? {}));
      } catch {
        return rpcError(id, JSONRPC.INTERNAL_ERROR, "Internal error");
      }
    }
    default:
      return rpcError(id, JSONRPC.METHOD_NOT_FOUND, `Method not found: ${method}`);
  }
}

function unauthorized(c: Context<{ Bindings: EnvBindings }>, invalidToken: boolean) {
  const parts = [`resource_metadata="${protectedResourceMetadataUrl(c)}"`, `scope="read draft"`];
  if (invalidToken) parts.unshift(`error="invalid_token"`);
  c.header("WWW-Authenticate", `Bearer ${parts.join(", ")}`);
  return c.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized: connect Ads Talk via OAuth" } },
    401,
  );
}

export async function handleMcpRpc(c: Context<{ Bindings: EnvBindings }>) {
  const authHeader = c.req.header("authorization");
  const token: VerifiedMcpToken | null = await verifyMcpBearer(c.env.DB, authHeader, mcpResourceUrl(c));
  if (!token) return unauthorized(c, Boolean(authHeader));

  const versionHeader = c.req.header("mcp-protocol-version");
  if (versionHeader && !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(versionHeader)) {
    return c.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: JSONRPC.INVALID_REQUEST,
          message: `Unsupported MCP-Protocol-Version: ${versionHeader}. Supported: ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")}`,
        },
      },
      400,
    );
  }

  let message: unknown;
  try {
    message = JSON.parse(await c.req.text());
  } catch {
    return c.json({ jsonrpc: "2.0", id: null, error: { code: JSONRPC.PARSE_ERROR, message: "Parse error" } }, 400);
  }

  const baseUrl = getBaseUrl(c);
  const outcome = await dispatchJsonRpc(message, {
    callTool: (name, args) => callMcpTool({ db: c.env.DB, token, baseUrl }, name, args),
  });
  if (outcome.kind === "accepted") return c.body(null, 202);
  return c.json(outcome.body, outcome.status as 200 | 400);
}

// GET would open a server-to-client SSE stream and DELETE would end a session; this server
// offers neither, which the spec signals with 405.
export function handleMcpMethodNotAllowed(c: Context<{ Bindings: EnvBindings }>) {
  c.header("Allow", "POST");
  return c.json(
    { jsonrpc: "2.0", id: null, error: { code: JSONRPC.INVALID_REQUEST, message: "Method not allowed. Use POST." } },
    405,
  );
}
