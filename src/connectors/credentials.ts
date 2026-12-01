import type { EnvelopeVault } from "../core/crypto.ts";
import type { ChannelId, EnvBindings } from "../core/types.ts";
import type { WorkspaceDB } from "../core/workspace-db.ts";
import type { PlatformCredentials } from "./adapters/types.ts";
import { fetchJson, PlatformAuthError } from "./http.ts";

// Loads a connection's decrypted credentials and refreshes short-lived OAuth tokens
// (Google, LinkedIn) before they expire, persisting the new token back to the vault.

const GOOGLE_CHANNELS = new Set<ChannelId>(["ga4", "google_ads", "youtube_organic"]);
const LINKEDIN_CHANNELS = new Set<ChannelId>(["linkedin_ads", "linkedin_organic"]);
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export function credentialPurpose(channel: ChannelId, kind: "read" | "write"): string {
  return `conn:${channel}:${kind}`;
}

export async function encryptCredentials(
  wdb: WorkspaceDB,
  vault: EnvelopeVault,
  channel: ChannelId,
  kind: "read" | "write",
  creds: PlatformCredentials,
): Promise<string> {
  const ws = await wdb.getWorkspace();
  return vault.encryptForWorkspace(ws.id, ws.wrapped_dek, ws.kek_version, JSON.stringify(creds), credentialPurpose(channel, kind));
}

export async function decryptCredentials(
  wdb: WorkspaceDB,
  vault: EnvelopeVault,
  channel: ChannelId,
  kind: "read" | "write",
  ciphertext: string,
): Promise<PlatformCredentials> {
  const ws = await wdb.getWorkspace();
  const raw = await vault.decryptForWorkspace(ws.id, ws.wrapped_dek, ws.kek_version, ciphertext, credentialPurpose(channel, kind));
  const parsed = JSON.parse(raw) as PlatformCredentials;
  if (!parsed.accessToken && typeof parsed.apiKey === "string") parsed.accessToken = parsed.apiKey;
  return parsed;
}

function isExpiring(creds: PlatformCredentials): boolean {
  if (!creds.expiresAt) return false;
  return new Date(creds.expiresAt).getTime() - Date.now() < REFRESH_MARGIN_MS;
}

async function refreshGoogle(env: EnvBindings, creds: PlatformCredentials): Promise<PlatformCredentials> {
  if (!creds.refreshToken || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new PlatformAuthError("Google", "Access token expired and no refresh token is available. Reconnect Google.");
  }
  const json = await fetchJson<{ access_token?: string; expires_in?: number; scope?: string }>(
    "Google",
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: creds.refreshToken,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
      }).toString(),
    },
  ).catch((err: unknown) => {
    // invalid_grant means the user revoked access or the refresh token expired.
    throw new PlatformAuthError("Google", err instanceof Error ? err.message : "Token refresh failed");
  });
  if (!json.access_token) throw new PlatformAuthError("Google", "Token refresh returned no access token");
  return {
    ...creds,
    accessToken: json.access_token,
    expiresAt: new Date(Date.now() + (json.expires_in ?? 3600) * 1000).toISOString(),
    scope: json.scope ?? creds.scope,
  };
}

async function refreshLinkedIn(env: EnvBindings, creds: PlatformCredentials): Promise<PlatformCredentials> {
  if (!creds.refreshToken || !env.LINKEDIN_CLIENT_ID || !env.LINKEDIN_CLIENT_SECRET) {
    throw new PlatformAuthError("LinkedIn", "Access token expired. Reconnect LinkedIn.");
  }
  const json = await fetchJson<{
    access_token?: string;
    expires_in?: number;
    refresh_token?: string;
  }>("LinkedIn", "https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: creds.refreshToken,
      client_id: env.LINKEDIN_CLIENT_ID,
      client_secret: env.LINKEDIN_CLIENT_SECRET,
    }).toString(),
  }).catch((err: unknown) => {
    throw new PlatformAuthError("LinkedIn", err instanceof Error ? err.message : "Token refresh failed");
  });
  if (!json.access_token) throw new PlatformAuthError("LinkedIn", "Token refresh returned no access token");
  return {
    ...creds,
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? creds.refreshToken,
    expiresAt: new Date(Date.now() + (json.expires_in ?? 5_184_000) * 1000).toISOString(),
  };
}

// Returns usable credentials, refreshing and re-saving them when they are about to expire.
export async function loadFreshCredentials(params: {
  wdb: WorkspaceDB;
  vault: EnvelopeVault;
  env: EnvBindings;
  connectionId: string;
  channel: ChannelId;
  kind: "read" | "write";
  ciphertext: string;
}): Promise<PlatformCredentials> {
  let creds = await decryptCredentials(params.wdb, params.vault, params.channel, params.kind, params.ciphertext);
  if (!isExpiring(creds)) return creds;

  if (GOOGLE_CHANNELS.has(params.channel)) {
    creds = await refreshGoogle(params.env, creds);
  } else if (LINKEDIN_CHANNELS.has(params.channel)) {
    creds = await refreshLinkedIn(params.env, creds);
  } else {
    // Meta long-lived tokens (60 days) and others cannot be refreshed server-side.
    throw new PlatformAuthError(params.channel, "Access token expired. Reconnect this account.");
  }

  const column = params.kind === "read" ? "encrypted_read_credentials" : "encrypted_write_credentials";
  await params.wdb.updateById("connections", params.connectionId, {
    [column]: await encryptCredentials(params.wdb, params.vault, params.channel, params.kind, creds),
  });
  return creds;
}
