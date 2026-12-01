import type { ChannelId, EnvBindings } from "../../core/types.ts";
import type { WorkspaceDB } from "../../core/workspace-db.ts";

export interface PlatformCredentials {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string; // ISO timestamp
  scope?: string;
  apiKey?: string; // Windsor and other key-based bridges
  [key: string]: unknown;
}

export interface AdapterConnection {
  id: string;
  channel: ChannelId;
  authMode: string;
  accountId: string;
  accountName: string;
  metadata: Record<string, unknown>;
}

export interface AdapterContext {
  wdb: WorkspaceDB;
  storage: R2Bucket;
  env: EnvBindings;
  connection: AdapterConnection;
  credentials: PlatformCredentials;
  startDate: string; // YYYY-MM-DD inclusive
  endDate: string; // YYYY-MM-DD inclusive
  currency: string; // workspace reporting currency
  // Archives a raw API payload to R2 (workspace-scoped) and returns the key.
  archive(label: string, payload: unknown): Promise<string>;
}

export interface AdapterResult {
  rowsUpserted: number;
  creativesMirrored: number;
  breakdownsUpserted?: number;
  note?: string;
}

export interface ChannelAdapter {
  channel: ChannelId;
  // Human-readable platform name used in error messages.
  platform: string;
  sync(ctx: AdapterContext): Promise<AdapterResult>;
}
