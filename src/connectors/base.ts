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
    supportsCampaignWrite: false,
    // Documented at business-api.tiktok.com/portal/docs?id=1873496895169554. It uses its own
    // MCP authorization flow; the sync below uses the Marketing API instead.
    officialMcpEndpoint: "https://business-api.tiktok.com/open_mcp/tt-ads-mcp-layer",
    oauthAuthorizeUrl: "https://business-api.tiktok.com/portal/auth",
    // TikTok permissions are chosen in the developer app settings, not requested as scope strings.
    defaultScopes: [],
    dayOnePath: "Connect through TikTok OAuth with a TikTok for Business developer app. Syncs daily ad-level reporting, names, video covers, and age, gender and country breakdowns through Marketing API v1.3.",
    approvalNote: "The developer app must be approved on the TikTok API for Business portal with Ad Account Management and Reporting permissions before other advertisers can authorize it.",
  },
  {
    id: "google_ads",
    name: "Google Ads",
    shortName: "Google Ads",
    category: "paid",
    supportedAuthModes: ["oauth", "byo_token", "csv_email"],
    supportsCampaignWrite: false,
    oauthAuthorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    defaultScopes: ["https://www.googleapis.com/auth/adwords"],
    dayOnePath: "Connect with Google OAuth. Manager (MCC) accounts list their client accounts. Syncs daily ad-level metrics plus age, gender and country breakdowns.",
    approvalNote: "API access belongs to the Google Cloud project: the default Test level only reaches test accounts, so apply for Explorer or Basic access before connecting production accounts.",
  },
  {
    id: "linkedin_ads",
    name: "LinkedIn Ads",
    shortName: "LinkedIn Ads",
    category: "paid",
    supportedAuthModes: ["oauth", "windsor", "csv_email"],
    supportsCampaignWrite: false,
    oauthAuthorizeUrl: "https://www.linkedin.com/oauth/v2/authorization",
    defaultScopes: ["r_ads", "r_ads_reporting", "rw_ads"],
    dayOnePath: "Connect with LinkedIn OAuth once the developer app has Advertising API access. Syncs daily creative-level spend, clicks, conversions and lead form results.",
    approvalNote: "Advertising API access is requested per developer app. Development tier already allows read-only reporting; Standard tier, reviewed by LinkedIn, is only needed for campaign edits beyond 5 ad accounts.",
  },
  {
    id: "x_ads",
    name: "X Ads (Twitter)",
    shortName: "X Ads",
    category: "paid",
    supportedAuthModes: ["oauth", "byo_token", "windsor", "csv_email"],
    supportsCampaignWrite: false,
    oauthAuthorizeUrl: "https://twitter.com/i/oauth2/authorize",
    defaultScopes: ["ads:read", "ads:write", "offline.access"],
    dayOnePath: "No direct API sync yet. Import X Ads data with the CSV or email drop, or through the Windsor.ai bridge.",
    approvalNote: "A direct sync would need X Ads API access approval from X.",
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
    dayOnePath: "No direct API sync yet. Import TikTok organic data with the CSV or email drop.",
    approvalNote: "A direct sync would use the TikTok Display API, a separate app review on developers.tiktok.com.",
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
    dayOnePath: "No direct API sync yet. Import LinkedIn Page data with the CSV or email drop.",
    approvalNote: "A direct sync would need LinkedIn Community Management API approval, a separate product from the Advertising API.",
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
    dayOnePath: "Shares the Google OAuth app with GA4. Syncs daily channel views, likes, comments and shares plus lifetime stats and thumbnails for the 50 most recent uploads.",
    approvalNote: "Until the Google OAuth consent screen is verified, only listed test users (up to 100) can connect.",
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
