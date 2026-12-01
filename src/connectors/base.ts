import type { AuthMode, ChannelCategory, ChannelId } from "../core/types.ts";

export interface ConnectorCatalogEntry {
  id: ChannelId;
  name: string;
  shortName: string;
  category: ChannelCategory;
  supportedAuthModes: AuthMode[];
  supportsCampaignWrite: boolean;
  officialMcpEndpoint?: string;
  oauthAuthorizeUrl?: string;
  defaultScopes: string[];
  dayOnePath: string;
  approvalNote: string;
}

export const CONNECTOR_CATALOG: ConnectorCatalogEntry[] = [
  {
    id: "meta_ads",
    name: "Meta Ads (Facebook & Instagram)",
    shortName: "Meta Ads",
    category: "paid",
    supportedAuthModes: ["oauth", "system_user", "byo_token", "csv_email"],
    supportsCampaignWrite: true,
    officialMcpEndpoint: "https://mcp.facebook.com/ads",
    oauthAuthorizeUrl: "https://www.facebook.com/v22.0/dialog/oauth",
    defaultScopes: ["ads_read", "ads_management", "business_management"],
    dayOnePath: "Use Agency System User token in Development Mode immediately; public OAuth unlocks after Meta App Review.",
    approvalNote: "Requires Meta Business Verification + App Review screencast for public Advanced Access.",
  },
  {
    id: "ga4",
    name: "Google Analytics 4",
    shortName: "GA4",
    category: "web",
    supportedAuthModes: ["oauth", "csv_email"],
    supportsCampaignWrite: false,
    oauthAuthorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    defaultScopes: ["https://www.googleapis.com/auth/analytics.readonly"],
    dayOnePath: "Google OAuth works on Day 1 for up to 100 test users; no CASA Tier 2 audit required for analytics.readonly.",
    approvalNote: "Submit lightweight OAuth consent verification to remove unverified app warning publicly.",
  },
  {
    id: "tiktok_ads",
    name: "TikTok Ads (Business)",
    shortName: "TikTok Ads",
    category: "paid",
    supportedAuthModes: ["mcp_pkce", "oauth", "byo_token", "csv_email"],
    supportsCampaignWrite: true,
    officialMcpEndpoint: "https://business-api.tiktok.com/open_mcp/tt-ads-mcp-layer",
    oauthAuthorizeUrl: "https://business-api.tiktok.com/portal/auth",
    defaultScopes: ["ad_account.read", "reporting.read", "campaign.write", "creative.write"],
    dayOnePath: "Official TikTok for Business MCP uses OAuth 2.0 + PKCE against any Business account with zero developer app review (30-day session).",
    approvalNote: "Submit corporate entity Marketing API app in parallel for unattended bulk background syncs.",
  },
  {
    id: "google_ads",
    name: "Google Ads",
    shortName: "Google Ads",
    category: "paid",
    supportedAuthModes: ["oauth", "byo_token", "csv_email"],
    supportsCampaignWrite: true,
    oauthAuthorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    defaultScopes: ["https://www.googleapis.com/auth/adwords"],
    dayOnePath: "Connect MCC + Google Ads Developer Token (apply Basic/Standard access in Week 1).",
    approvalNote: "Test token works on test accounts; Basic access covers production client accounts.",
  },
  {
    id: "linkedin_ads",
    name: "LinkedIn Ads",
    shortName: "LinkedIn Ads",
    category: "paid",
    supportedAuthModes: ["oauth", "windsor", "csv_email"],
    supportsCampaignWrite: true,
    oauthAuthorizeUrl: "https://www.linkedin.com/oauth/v2/authorization",
    defaultScopes: ["r_ads", "r_ads_reporting", "rw_ads"],
    dayOnePath: "Development tier covers owned agency accounts immediately; bridge external clients with Windsor/CSV until Standard tier approves.",
    approvalNote: "Standard tier is granted at LinkedIn's discretion once a live demo is ready.",
  },
  {
    id: "x_ads",
    name: "X Ads (Twitter)",
    shortName: "X Ads",
    category: "paid",
    supportedAuthModes: ["oauth", "byo_token", "windsor", "csv_email"],
    supportsCampaignWrite: true,
    oauthAuthorizeUrl: "https://twitter.com/i/oauth2/authorize",
    defaultScopes: ["ads:read", "ads:write", "offline.access"],
    dayOnePath: "Submit X Ads API access form on Day 1; use CSV/Email drop or Windsor bridge while review clears.",
    approvalNote: "Monitors HTTP 402 credit-depletion responses and strict static rate limits.",
  },
  {
    id: "instagram_organic",
    name: "Instagram Organic",
    shortName: "IG Organic",
    category: "organic",
    supportedAuthModes: ["oauth", "system_user", "csv_email"],
    supportsCampaignWrite: false,
    oauthAuthorizeUrl: "https://www.facebook.com/v22.0/dialog/oauth",
    defaultScopes: ["instagram_basic", "instagram_manage_insights", "pages_show_list"],
    dayOnePath: "Shares Meta Business App and System User token; pairs organic Reels/Posts directly with Meta Ads for Boost Candidates.",
    approvalNote: "Bundled into Meta App Review alongside Meta Ads.",
  },
  {
    id: "facebook_organic",
    name: "Facebook Pages Organic",
    shortName: "FB Organic",
    category: "organic",
    supportedAuthModes: ["oauth", "system_user", "csv_email"],
    supportsCampaignWrite: false,
    oauthAuthorizeUrl: "https://www.facebook.com/v22.0/dialog/oauth",
    defaultScopes: ["pages_show_list", "pages_read_engagement"],
    dayOnePath: "Shares Meta Business App and System User token.",
    approvalNote: "Bundled into Meta App Review.",
  },
  {
    id: "tiktok_organic",
    name: "TikTok Organic (Display API)",
    shortName: "TikTok Organic",
    category: "organic",
    supportedAuthModes: ["oauth", "csv_email"],
    supportsCampaignWrite: false,
    oauthAuthorizeUrl: "https://www.tiktok.com/v2/auth/authorize/",
    defaultScopes: ["user.info.basic", "user.info.stats", "video.list"],
    dayOnePath: "Separate portal (developers.tiktok.com) from TikTok Marketing API; matched to Spark Ads by video ID.",
    approvalNote: "Requires verified domain and screencast on developers.tiktok.com.",
  },
  {
    id: "linkedin_organic",
    name: "LinkedIn Pages Organic",
    shortName: "LI Organic",
    category: "organic",
    supportedAuthModes: ["oauth", "csv_email"],
    supportsCampaignWrite: false,
    oauthAuthorizeUrl: "https://www.linkedin.com/oauth/v2/authorization",
    defaultScopes: ["r_organization_social", "rw_organization_admin"],
    dayOnePath: "Requires LinkedIn Community Management API approval; CSV drop works on Day 1.",
    approvalNote: "Separate product track from LinkedIn Advertising API.",
  },
  {
    id: "youtube_organic",
    name: "YouTube Analytics",
    shortName: "YouTube",
    category: "organic",
    supportedAuthModes: ["oauth", "csv_email"],
    supportsCampaignWrite: false,
    oauthAuthorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    defaultScopes: [
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/yt-analytics.readonly",
    ],
    dayOnePath: "Shares Google Cloud OAuth app with GA4; works Day 1 for up to 100 test users.",
    approvalNote: "Verify alongside GA4 consent screen.",
  },
  {
    id: "csv_email",
    name: "Universal CSV & Email Drop",
    shortName: "CSV / Email",
    category: "revenue",
    supportedAuthModes: ["csv_email"],
    supportsCampaignWrite: false,
    defaultScopes: [],
    dayOnePath: "Live on Day 1: drag-and-drop CSVs or forward daily sales/ticket/ad reports (UTF-8 or Japanese Shift-JIS) to your workspace drop address.",
    approvalNote: "Zero external API approval needed.",
  },
  {
    id: "windsor",
    name: "Windsor.ai Connector Bridge",
    shortName: "Windsor.ai",
    category: "bridge",
    supportedAuthModes: ["windsor"],
    supportsCampaignWrite: false,
    defaultScopes: [],
    dayOnePath: "Optional agency shortcut: plug in a Windsor.ai API key to sync long-tail or pending-approval accounts immediately.",
    approvalNote: "Optional plugin slot; BYO Windsor.ai key encrypted in workspace vault.",
  },
];

export function getConnectorMeta(channel: string): ConnectorCatalogEntry | undefined {
  return CONNECTOR_CATALOG.find((c) => c.id === channel);
}
