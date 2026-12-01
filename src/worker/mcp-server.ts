// Remote MCP server (Streamable HTTP) and its OAuth 2.1 authorization server.
// Implementation lives in ./mcp/; this module is the stable import surface for index.ts.
//   mcp/oauth-core.ts  pure validation helpers (redirect URIs, PKCE, resource, DCR body)
//   mcp/oauth.ts       discovery metadata, DCR, authorize/consent, token, refresh, revoke
//   mcp/tools.ts       tool registry (zod schemas, annotations) and execution
//   mcp/transport.ts   JSON-RPC dispatch and the /mcp HTTP handlers

export {
  getBaseUrl,
  handleAuthorizationServerMetadata,
  handleOAuthAuthorizeGet,
  handleOAuthAuthorizePost,
  handleOAuthRegister,
  handleOAuthRevoke,
  handleOAuthToken,
  handleProtectedResourceMetadata,
  listUserMcpGrants,
  revokeUserMcpGrant,
} from "./mcp/oauth.ts";
export { MCP_TOOL_LIST } from "./mcp/tools.ts";
export { handleMcpMethodNotAllowed, handleMcpRpc } from "./mcp/transport.ts";
