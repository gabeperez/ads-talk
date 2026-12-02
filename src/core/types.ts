export type WorkspaceRole = "owner" | "admin" | "editor" | "viewer";

export const ROLE_RANK: Record<WorkspaceRole, number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

export type ChannelId =
  | "meta_ads"
  | "google_ads"
  | "tiktok_ads"
  | "linkedin_ads"
  | "x_ads"
  | "instagram_organic"
  | "facebook_organic"
  | "tiktok_organic"
  | "linkedin_organic"
  | "youtube_organic"
  | "ga4"
  | "csv_email"
  | "windsor";

export type ChannelCategory = "paid" | "organic" | "web" | "revenue" | "bridge";

export type AuthMode =
  | "oauth"
  | "system_user"
  | "mcp_pkce"
  | "byo_token"
  | "csv_email"
  | "windsor";

export interface WorkspaceLabel {
  name: string;
  tone: "teal" | "orange" | "stone" | "ochre" | "plum";
}

export interface WorkspaceRecord {
  id: string;
  org_id: string;
  name: string;
  slug: string;
  labels_json: string;
  currency: string;
  timezone: string;
  ingest_email_token: string;
  allowed_ingest_senders_json: string;
  target_cpa: number | null;
  target_roas: number | null;
  target_mer: number | null;
  monthly_budget_target: number | null;
  wrapped_dek: string;
  kek_version: string;
  created_at: string;
}

export interface WorkspaceContext {
  userId: string;
  userEmail: string;
  workspaceId: string;
  role: WorkspaceRole;
  actorClient: string; // e.g., "web", "mcp:claude", "mcp:chatgpt", "mcp:gemini"
  mcpScope?: "read" | "draft";
}

export interface CreativeTags {
  hook?: string;
  format?: string;
  length?: string;
  offer?: string;
  talent?: string;
  text_overlay?: string;
  cta?: string;
  tagged_at?: string;
}

export interface GuardrailPolicy {
  workspace_id: string;
  max_daily_budget: number;
  max_budget_change_pct: number;
  allowed_account_ids: string[];
  naming_pattern: string;
  mandatory_utm_template: string;
  kill_switch_active: boolean;
  updated_at: string;
}

export interface GuardrailCheckResult {
  passed: boolean;
  violations: string[];
  warnings: string[];
  max7dSpendExposure: number;
}

export interface EnvBindings {
  DB: D1Database;
  // Durable per-connection sync runs (see src/worker/sync-workflow.ts).
  SYNC_WORKFLOW?: Workflow<import("../worker/sync-workflow.ts").SyncWorkflowParams>;
  STORAGE: R2Bucket;
  WORKSPACE_AGENT: DurableObjectNamespace;
  ASSETS?: Fetcher;
  APP_MODE?: string;
  ALLOW_PUBLIC_SIGNUP?: string;
  APP_BASE_URL?: string;
  INGEST_EMAIL_DOMAIN?: string;
  MASTER_KEK_V1?: string;
  MASTER_KEK_VERSION?: string;
  SESSION_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_OPTIONAL_SCOPES?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_ADS_DEVELOPER_TOKEN?: string;
  TIKTOK_APP_ID?: string;
  TIKTOK_APP_SECRET?: string;
  LINKEDIN_CLIENT_ID?: string;
  LINKEDIN_CLIENT_SECRET?: string;
  X_CLIENT_ID?: string;
  X_CLIENT_SECRET?: string;
  CLOUDFLARE_AI_GATEWAY_URL?: string;
  DEFAULT_GEMINI_API_KEY?: string;
  // Transactional email (Cloudflare Email Service). Both must be set or mail is skipped.
  EMAIL?: SendEmail;
  EMAIL_FROM?: string;
  // Cloudflare Rate Limiting bindings. Each is optional so local dev and tests no-op.
  RL_LOGIN_IP?: RateLimit;
  RL_LOGIN_EMAIL?: RateLimit;
  RL_SIGNUP?: RateLimit;
  RL_ACCOUNT_EMAIL?: RateLimit;
  RL_OAUTH?: RateLimit;
  RL_MCP?: RateLimit;
  RL_SHARE?: RateLimit;
}
