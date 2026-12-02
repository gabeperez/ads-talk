// Brands group a workspace's connections (ad accounts, pages, GA4 properties, channels)
// by the business they belong to. A connection has at most one brand.

export const BRAND_COLORS = ["teal", "orange", "violet", "blue", "rose", "amber", "green", "slate"] as const;
export type BrandColor = (typeof BRAND_COLORS)[number];

export interface Brand {
  id: string;
  name: string;
  color: BrandColor;
  connectionIds: string[];
  accountIds: string[]; // connections.account_id of its connections
  channels: string[];
}

// Connection rows from GET /api/w/:wsId/connections gain these fields.
export interface ConnectionBrandFields {
  brandId: string | null;
  brandName: string | null;
  parentName: string | null; // platform parent: GA4 account, Meta business, Google Ads manager
}

export interface BrandSuggestion {
  key: string; // stable id for this suggestion within the response
  name: string; // proposed brand name, e.g. "Cura"
  confidence: "high" | "medium" | "single"; // single = one account with no match
  reason: string; // plain English, e.g. 'All 4 names contain "Cura"'
  connectionIds: string[];
  existingBrandId: string | null; // set when the group matches a brand that already exists
}

// GET    /api/w/:wsId/brands                     -> { brands: Brand[]; unassignedConnectionIds: string[] }
// POST   /api/w/:wsId/brands                     { name, color? } -> { brand: Brand }            (editor)
// PATCH  /api/w/:wsId/brands/:brandId            { name?, color? } -> { brand: Brand }           (editor)
// DELETE /api/w/:wsId/brands/:brandId            -> { ok: true } (its connections become unassigned) (editor)
// POST   /api/w/:wsId/brands/assign              { connectionIds, brandId: string | null } -> { ok: true } (editor)
// GET    /api/w/:wsId/brands/suggestions         -> { suggestions: BrandSuggestion[] } (only unassigned connections)
// POST   /api/w/:wsId/brands/suggestions/apply   { groups: Array<{ name: string; connectionIds: string[]; brandId?: string | null }> }
//                                                 -> { brands: Brand[] } (editor; creates or extends brands)
// POST   /api/w/:wsId/brands/:brandId/workspace  BrandWorkspaceRequest -> BrandWorkspaceResponse (admin of source)

export interface BrandWorkspaceRequest {
  name?: string; // defaults to the brand name
  mode: "copy" | "move"; // copy keeps the accounts in this workspace too
}

export interface BrandWorkspaceResponse {
  workspaceId: string;
  workspaceName: string;
  copiedConnections: number;
  skippedConnections: Array<{ connectionId: string; reason: string }>; // e.g. CSV-only, no credentials
  syncRunIds: string[]; // 365-day backfills started in the new workspace
}

// Report additions (see report-types.ts): ReportQuery.brandIds, AccountOption.brandId/brandName/parentName,
// ReportResponse.options.brands.
export interface BrandOption {
  id: string;
  name: string;
  color: BrandColor;
  accountIds: string[];
  spend: number; // in range
}
