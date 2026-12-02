import {
  ArrowsClockwise,
  Tag,
  CheckSquare,
  Copy,
  Key,
  PlugsConnected,
  ShieldCheck,
  SignIn,
  Trash,
  UploadSimple,
  UserPlus,
  X,
} from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router-dom";
import type { ConnectorCatalogEntry } from "../../connectors/base.ts";
import { LabelPill } from "../components/LabelPill.tsx";
import type { WorkspaceOutletContext } from "../components/WorkspaceLayout.tsx";
import { BrandsPanel } from "../components/settings/BrandsPanel.tsx";
import { ConnectionsList } from "../components/settings/ConnectionsList.tsx";
import type { Brand } from "../../core/brand-types.ts";
import { ApiError, apiFetch, type WorkspaceLabel } from "../lib/api.ts";

interface ConnectionItem {
  id: string;
  channel: string;
  auth_mode: string;
  status: string;
  account_id: string;
  account_name: string;
  last_synced_at: string | null;
  last_error: string | null;
  liveSync: boolean;
  latestSync: {
    status: "queued" | "running" | "succeeded" | "failed";
    error: string | null;
    created_at: string;
    finished_at: string | null;
  } | null;
  brandId?: string | null;
  brandName?: string | null;
  parentName?: string | null;
}

// Which platform sign-in reconnects a given channel.
const CHANNEL_PROVIDER: Record<string, "meta" | "google" | "tiktok" | "linkedin"> = {
  meta_ads: "meta",
  instagram_organic: "meta",
  facebook_organic: "meta",
  ga4: "google",
  google_ads: "google",
  youtube_organic: "google",
  tiktok_ads: "tiktok",
  linkedin_ads: "linkedin",
  linkedin_organic: "linkedin",
};

function connectionStatusLabel(conn: ConnectionItem): { text: string; tone: string } {
  if (!conn.liveSync) return { text: "CSV and email only", tone: "var(--ink-secondary)" };
  if (conn.latestSync?.status === "queued" || conn.latestSync?.status === "running") {
    return { text: "Syncing", tone: "var(--brand-teal)" };
  }
  if (conn.status === "needs_reauth") return { text: "Reconnect needed", tone: "var(--status-danger)" };
  if (conn.status === "error" || conn.latestSync?.status === "failed") {
    return { text: "Last sync failed", tone: "var(--status-danger)" };
  }
  if (!conn.last_synced_at) return { text: "Waiting for first sync", tone: "var(--ink-secondary)" };
  return { text: "Live", tone: "var(--brand-teal)" };
}

interface MemberItem {
  id: string;
  email: string;
  display_name: string;
  role: string;
  created_at: string;
}

interface PendingInviteItem {
  id: string;
  email: string;
  role: string;
  scope_type: string;
  expires_at: string;
}

interface OAuthProviderStatus {
  id: "meta" | "google" | "tiktok" | "linkedin";
  label: string;
  channels: string[];
  channelSummary: string;
  configured: boolean;
  callbackUrl: string;
}

interface DiscoveredOAuthAccount {
  channel: string;
  accountId: string;
  accountName: string;
  subtitle?: string;
}

export function SettingsPage() {
  const { workspace, refreshWorkspaces } = useOutletContext<WorkspaceOutletContext>();
  const [params, setParams] = useSearchParams();
  const activeTab = (params.get("tab") || "connections") as
    | "connections"
    | "brands"
    | "team"
    | "mcp"
    | "guardrails";

  const [connections, setConnections] = useState<ConnectionItem[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [catalog, setCatalog] = useState<ConnectorCatalogEntry[]>([]);
  const [oauthProviders, setOauthProviders] = useState<OAuthProviderStatus[]>([]);
  const [oauthStarting, setOauthStarting] = useState<string | null>(null);
  const [pendingPick, setPendingPick] = useState<{
    pendingId: string;
    provider: string;
    accounts: DiscoveredOAuthAccount[];
  } | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>({});
  const [confirmingPick, setConfirmingPick] = useState(false);
  const [members, setMembers] = useState<MemberItem[]>([]);
  const [invites, setInvites] = useState<PendingInviteItem[]>([]);
  const [byokKeys, setByokKeys] = useState<Array<{ id: string; provider: string; label: string; key_hint: string }>>([]);
  const [mcpTokens, setMcpTokens] = useState<Array<{ id: string; client_name: string; scope: string; allowedWorkspaceIds: string[]; last_used_at: string | null }>>([]);
  const [mcpEndpoint, setMcpEndpoint] = useState("");
  const [ingestDomain, setIngestDomain] = useState("ingest.gabe.social");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Connect Account form
  const [connChannel, setConnChannel] = useState("meta_ads");
  const [connAuthMode, setConnAuthMode] = useState("system_user");
  const [connAccountId, setConnAccountId] = useState("");
  const [connAccountName, setConnAccountName] = useState("");
  const [connReadToken, setConnReadToken] = useState("");
  const [connWriteToken, setConnWriteToken] = useState("");

  // CSV upload state
  const [csvChannel, setCsvChannel] = useState("csv_email");
  const [csvSourceType, setCsvSourceType] = useState<"paid" | "organic" | "web" | "revenue">("revenue");
  const [csvFile, setCsvFile] = useState<File | null>(null);

  // Team Invite form
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"admin" | "editor" | "viewer">("editor");
  const [inviteScope, setInviteScope] = useState<"workspaces" | "label" | "all">("workspaces");
  const [inviteLabelMatch, setInviteLabelMatch] = useState("Client");
  const [lastInviteUrl, setLastInviteUrl] = useState<string | null>(null);

  // BYOK Key form
  const [byokProvider, setByokProvider] = useState<"anthropic" | "openai" | "gemini" | "openrouter">("gemini");
  const [byokLabel, setByokLabel] = useState("Studio Gemini Flash");
  const [byokSecret, setByokSecret] = useState("");

  // Guardrails & Profile form
  const [wsName, setWsName] = useState(workspace.name);
  const [wsLabels, setWsLabels] = useState<WorkspaceLabel[]>(workspace.labels);
  const [addLabelName, setAddLabelName] = useState("");
  const [addLabelTone, setAddLabelTone] = useState<WorkspaceLabel["tone"]>("teal");
  const [maxDailyBudget, setMaxDailyBudget] = useState("500");
  const [maxChangePct, setMaxChangePct] = useState("25");
  const [namingPattern, setNamingPattern] = useState("{YYYYQ}_{CHANNEL}_{OBJECTIVE}_{GEO}_{CREATIVE}");
  const [utmTemplate, setUtmTemplate] = useState("utm_source={channel}&utm_medium=paid_social&utm_campaign={campaign}&utm_content={creative}");

  const loadAll = async () => {
    try {
      const [cfg, connRes, provRes, memRes, byokRes, mcpRes, guardRes] = await Promise.all([
        apiFetch<{ mcpEndpoint: string; ingestEmailDomain: string }>("/api/config"),
        apiFetch<{ connections: ConnectionItem[]; catalog: ConnectorCatalogEntry[] }>(
          `/api/w/${workspace.id}/connections`,
        ),
        apiFetch<{ providers: OAuthProviderStatus[] }>(`/api/w/${workspace.id}/oauth/providers`),
        apiFetch<{ members: MemberItem[]; pendingInvites: PendingInviteItem[] }>(
          `/api/w/${workspace.id}/members`,
        ),
        apiFetch<{ keys: Array<{ id: string; provider: string; label: string; key_hint: string }> }>(
          `/api/w/${workspace.id}/byok`,
        ),
        apiFetch<{ tokens: Array<{ id: string; client_name: string; scope: string; allowedWorkspaceIds: string[]; last_used_at: string | null }> }>(
          "/api/mcp/tokens",
        ),
        apiFetch<{ policy: { max_daily_budget: number; max_budget_change_pct: number; naming_pattern: string; mandatory_utm_template: string } }>(
          `/api/w/${workspace.id}/guardrails`,
        ),
      ]);
      setMcpEndpoint(cfg.mcpEndpoint);
      setIngestDomain(cfg.ingestEmailDomain);
      setConnections(connRes.connections);
      setCatalog(connRes.catalog);
      // Brands are optional here: an older server without the route leaves the list ungrouped.
      apiFetch<{ brands: Brand[] }>(`/api/w/${workspace.id}/brands`)
        .then((b) => setBrands(b.brands))
        .catch(() => setBrands([]));
      setOauthProviders(provRes.providers);
      setMembers(memRes.members);
      setInvites(memRes.pendingInvites);
      setByokKeys(byokRes.keys);
      setMcpTokens(mcpRes.tokens);
      setMaxDailyBudget(String(guardRes.policy.max_daily_budget));
      setMaxChangePct(String(guardRes.policy.max_budget_change_pct));
      setNamingPattern(guardRes.policy.naming_pattern);
      setUtmTemplate(guardRes.policy.mandatory_utm_template);
      setWsName(workspace.name);
      setWsLabels(workspace.labels);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load settings");
    }
  };

  useEffect(() => {
    void loadAll();
  }, [workspace.id]);

  // While any sync is queued or running, refresh the list so status updates on its own.
  const syncInFlight = connections.some(
    (c) => c.latestSync?.status === "queued" || c.latestSync?.status === "running",
  );
  useEffect(() => {
    if (!syncInFlight) return;
    const timer = window.setInterval(() => void loadAll(), 5000);
    return () => window.clearInterval(timer);
  }, [syncInFlight, workspace.id]);

  // Handle OAuth callback query params (?oauth_pick=... or ?oauth_error=...)
  useEffect(() => {
    const pickId = params.get("oauth_pick");
    const oauthErr = params.get("oauth_error");
    if (oauthErr) {
      setError(`Platform OAuth error: ${oauthErr}`);
      setParams({ tab: "connections" }, { replace: true });
      return;
    }
    if (!pickId) return;
    void (async () => {
      try {
        const res = await apiFetch<{
          pendingId: string;
          provider: string;
          accounts: DiscoveredOAuthAccount[];
        }>(`/api/w/${workspace.id}/oauth/pending/${encodeURIComponent(pickId)}`);
        setPendingPick(res);
        const initial: Record<string, boolean> = {};
        for (const a of res.accounts) {
          initial[`${a.channel}:${a.accountId}`] = true;
        }
        setSelectedKeys(initial);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : "Could not load discovered accounts");
        setParams({ tab: "connections" }, { replace: true });
      }
    })();
  }, [params, workspace.id]);

  const handleStartOAuth = async (providerId: OAuthProviderStatus["id"]) => {
    setError(null);
    setOauthStarting(providerId);
    try {
      const res = await apiFetch<{ authorizeUrl: string }>(
        `/api/w/${workspace.id}/oauth/${providerId}/start`,
        { method: "POST" },
      );
      window.location.href = res.authorizeUrl;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Could not start ${providerId} sign-in`);
      setOauthStarting(null);
    }
  };

  const handleConfirmOAuthPick = async () => {
    if (!pendingPick) return;
    const chosen = pendingPick.accounts.filter(
      (a) => selectedKeys[`${a.channel}:${a.accountId}`],
    );
    if (chosen.length === 0) {
      setError("Select at least one account to connect.");
      return;
    }
    setConfirmingPick(true);
    setError(null);
    try {
      const res = await apiFetch<{ connectedCount: number }>(
        `/api/w/${workspace.id}/oauth/pending/${encodeURIComponent(pendingPick.pendingId)}/confirm`,
        {
          method: "POST",
          body: JSON.stringify({
            selected: chosen.map((c) => ({
              channel: c.channel,
              accountId: c.accountId,
              accountName: c.accountName,
            })),
          }),
        },
      );
      setPendingPick(null);
      setParams({ tab: "connections" }, { replace: true });
      setNotice(`Connected ${res.connectedCount} account(s) via ${pendingPick.provider.toUpperCase()} OAuth.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to save selected accounts");
    } finally {
      setConfirmingPick(false);
    }
  };

  const run = async (msg: string, fn: () => Promise<unknown>) => {
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(msg);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Operation failed");
    }
  };

  const ingestEmail = `ingest+${workspace.ingestEmailToken}@${ingestDomain}`;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-medium md:text-3xl">Workspace Settings</h1>
        <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
          Isolated configuration for <strong>{workspace.name}</strong>. Tokens are encrypted with this workspace&rsquo;s dedicated AES-256-GCM key.
        </p>
      </div>

      <div role="tablist" aria-label="Settings sections" className="flex flex-wrap gap-2">
        {[
          { id: "connections", label: "Connections & CSV", icon: PlugsConnected },
          { id: "brands", label: "Brands", icon: Tag },
          { id: "team", label: "Team & Invites", icon: UserPlus },
          { id: "mcp", label: "MCP & AI Keys", icon: Key },
          { id: "guardrails", label: "Guardrails & Labels", icon: ShieldCheck },
        ].map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            onClick={() => setParams({ tab: id })}
            className={activeTab === id ? "btn-teal" : "btn-secondary"}
          >
            <Icon size={16} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      {notice && (
        <div
          role="status"
          className="studio-surface p-3.5 text-sm font-medium"
          style={{
            backgroundColor: "var(--brand-teal-tint)",
            borderColor: "var(--brand-teal)",
            color: "var(--brand-teal)",
          }}
        >
          {notice}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="studio-surface p-3.5 text-sm font-medium"
          style={{
            backgroundColor: "var(--status-danger-tint)",
            borderColor: "var(--status-danger)",
            color: "var(--status-danger)",
          }}
        >
          {error}
        </div>
      )}

      {/* TAB 1: CONNECTIONS, 1-CLICK OAUTH, ALL 13 CATALOG & CSV/EMAIL DROP */}
      {activeTab === "connections" && (
        <div className="space-y-6">
          {/* 1-Click OAuth Connect Bar */}
          <section className="studio-surface p-5">
            <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
              <div>
                <h2 className="font-display text-lg font-medium">One-Click Platform Sign-In</h2>
                <p className="mt-1 text-xs" style={{ color: "var(--ink-secondary)" }}>
                  Sign in with Meta, Google, TikTok, or LinkedIn and pick the ad accounts, pages, and analytics properties to sync. X, TikTok organic, and LinkedIn Pages come in through CSV or the email drop for now.
                </p>
              </div>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {oauthProviders.map((prov) => (
                <div
                  key={prov.id}
                  className="studio-sunken flex flex-col justify-between gap-3 rounded-lg p-3.5"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{prov.label}</span>
                      <span
                        className="font-mono-num text-[11px]"
                        style={{
                          color: prov.configured ? "var(--brand-teal)" : "var(--ink-secondary)",
                        }}
                      >
                        {prov.configured ? "Ready" : "App key needed"}
                      </span>
                    </div>
                    <p className="mt-1 text-xs" style={{ color: "var(--ink-secondary)" }}>
                      {prov.channelSummary}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={!prov.configured || oauthStarting === prov.id}
                    onClick={() => void handleStartOAuth(prov.id)}
                    className={prov.configured ? "btn-teal w-full text-xs" : "btn-secondary w-full text-xs"}
                  >
                    <SignIn size={15} aria-hidden="true" />
                    {oauthStarting === prov.id
                      ? "Redirecting..."
                      : prov.configured
                        ? `Continue with ${prov.label}`
                        : `Configure ${prov.label} App`}
                  </button>
                </div>
              ))}
            </div>
          </section>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run(`Connected ${connChannel}`, async () => {
                  await apiFetch(`/api/w/${workspace.id}/connections`, {
                    method: "POST",
                    body: JSON.stringify({
                      channel: connChannel,
                      authMode: connAuthMode,
                      accountId: connAccountId,
                      accountName: connAccountName,
                      readToken: connReadToken || undefined,
                      writeToken: connWriteToken || undefined,
                    }),
                  });
                  setConnAccountId("");
                  setConnAccountName("");
                  setConnReadToken("");
                  setConnWriteToken("");
                });
              }}
              className="studio-surface space-y-4 p-5"
            >
              <h2 className="font-display text-lg font-medium">Manual Token / System User (Advanced)</h2>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="conn-channel" className="mb-1 block text-xs font-semibold">Channel</label>
                  <select id="conn-channel" className="studio-input text-sm" value={connChannel} onChange={(e) => setConnChannel(e.target.value)}>
                    {catalog.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="conn-mode" className="mb-1 block text-xs font-semibold">Auth Mode</label>
                  <select id="conn-mode" className="studio-input text-sm" value={connAuthMode} onChange={(e) => setConnAuthMode(e.target.value)}>
                    <option value="system_user">Agency System User (Day 1)</option>
                    <option value="oauth">Platform OAuth 2.0</option>
                    <option value="byo_token">BYO Developer Token</option>
                    <option value="windsor">Windsor.ai API Key</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="conn-acc-id" className="mb-1 block text-xs font-semibold">Account / Property ID</label>
                  <input id="conn-acc-id" type="text" required placeholder="e.g., act_123456 or 412908123" className="studio-input text-sm" value={connAccountId} onChange={(e) => setConnAccountId(e.target.value)} />
                </div>
                <div>
                  <label htmlFor="conn-acc-name" className="mb-1 block text-xs font-semibold">Display Name</label>
                  <input id="conn-acc-name" type="text" required placeholder="e.g., Brand US Ad Account" className="studio-input text-sm" value={connAccountName} onChange={(e) => setConnAccountName(e.target.value)} />
                </div>
              </div>
              <div>
                <label htmlFor="conn-read-tok" className="mb-1 block text-xs font-semibold">Read Token / API Key (encrypted with workspace DEK)</label>
                <input id="conn-read-tok" type="password" placeholder="Optional for staged setup; required for live pulls" className="studio-input text-sm" value={connReadToken} onChange={(e) => setConnReadToken(e.target.value)} />
              </div>
              <div>
                <label htmlFor="conn-write-tok" className="mb-1 block text-xs font-semibold">Separate Write Token (decrypted only on Human Approval)</label>
                <input id="conn-write-tok" type="password" placeholder="Optional; kept separate from read syncs" className="studio-input text-sm" value={connWriteToken} onChange={(e) => setConnWriteToken(e.target.value)} />
              </div>
              <button type="submit" className="btn-primary w-full">
                Save Encrypted Connection
              </button>
            </form>

            {/* CSV Upload + Spoof-Proof Cloudflare Email Worker Drop */}
            <div className="space-y-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!csvFile) return;
                  void run("CSV ingested into canonical warehouse", async () => {
                    const form = new FormData();
                    form.append("file", csvFile);
                    form.append("channel", csvChannel);
                    form.append("sourceType", csvSourceType);
                    await apiFetch(`/api/w/${workspace.id}/ingest/csv`, { method: "POST", body: form });
                    setCsvFile(null);
                  });
                }}
                className="studio-surface space-y-3 p-5"
              >
                <h2 className="font-display text-lg font-medium">Upload CSV (UTF-8 &amp; Shift-JIS)</h2>
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                  Auto-detects Japanese Shift-JIS and UTF-8 exports for ad performance, organic social posts, or ticket/sales revenue.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="csv-chan" className="mb-1 block text-xs font-semibold">Channel</label>
                    <select id="csv-chan" className="studio-input text-sm" value={csvChannel} onChange={(e) => setCsvChannel(e.target.value)}>
                      <option value="csv_email">Sales / Ticketing Revenue</option>
                      <option value="meta_ads">Meta Ads Export</option>
                      <option value="instagram_organic">Instagram Organic Export</option>
                      <option value="facebook_organic">Facebook Organic Export</option>
                      <option value="tiktok_ads">TikTok Ads Export</option>
                      <option value="x_ads">X Ads Export</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="csv-src" className="mb-1 block text-xs font-semibold">Data Type</label>
                    <select id="csv-src" className="studio-input text-sm" value={csvSourceType} onChange={(e) => setCsvSourceType(e.target.value as typeof csvSourceType)}>
                      <option value="revenue">Revenue / Sales</option>
                      <option value="paid">Paid Ads</option>
                      <option value="organic">Organic Social</option>
                      <option value="web">Web / GA4</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label htmlFor="csv-file" className="mb-1 block text-xs font-semibold">CSV File</label>
                  <input
                    id="csv-file"
                    type="file"
                    accept=".csv,text/csv"
                    required
                    className="studio-input text-sm"
                    onChange={(e) => setCsvFile(e.target.files?.[0] || null)}
                  />
                </div>
                <button type="submit" disabled={!csvFile} className="btn-teal w-full">
                  <UploadSimple size={18} aria-hidden="true" />
                  Ingest CSV into {workspace.name}
                </button>
              </form>

              <div className="studio-surface p-5">
                <h2 className="font-display text-base font-medium">Inbound Email Report Drop (Cloudflare Email Worker)</h2>
                <p className="mt-1 text-xs" style={{ color: "var(--ink-secondary)" }}>
                  Forward scheduled sales or ad report emails with CSV attachments to this rotatable workspace token address:
                </p>
                <div className="studio-sunken mt-2 flex items-center justify-between gap-2 p-2.5 font-mono-num text-xs">
                  <span className="truncate">{ingestEmail}</span>
                  <button
                    type="button"
                    onClick={() => void navigator.clipboard.writeText(ingestEmail)}
                    className="btn-secondary min-h-[36px] shrink-0 px-2.5 text-xs"
                  >
                    <Copy size={14} aria-hidden="true" /> Copy
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void run("Rotated workspace email drop token", async () => {
                      await apiFetch(`/api/w/${workspace.id}/rotate-ingest-token`, { method: "POST" });
                      await refreshWorkspaces();
                    })
                  }
                  className="btn-secondary mt-3 text-xs"
                >
                  Rotate Drop Token
                </button>
              </div>
            </div>
          </div>

          {/* Connected Accounts List */}
          <section className="studio-surface p-5">
            <h2 className="font-display text-lg font-medium">Active Workspace Connections</h2>
            {connections.length === 0 ? (
              <p className="mt-2 text-sm" style={{ color: "var(--ink-secondary)" }}>
                No accounts connected to {workspace.name} yet.
              </p>
            ) : (
              <div className="mt-3">
                <ConnectionsList
                  connections={connections}
                  brands={brands}
                  canEdit={workspace.role !== "viewer"}
                  onAssign={(connectionIds, brandId) =>
                    run(
                      brandId ? `Assigned ${connectionIds.length} account${connectionIds.length === 1 ? "" : "s"}` : "Brand removed",
                      () =>
                        apiFetch(`/api/w/${workspace.id}/brands/assign`, {
                          method: "POST",
                          body: JSON.stringify({ connectionIds, brandId }),
                        }),
                    )
                  }
                  renderStatus={(c) => {
                    const conn = c as ConnectionItem;
                    return (
                      <>
                        <p className="text-xs">
                          <span className="font-semibold" style={{ color: connectionStatusLabel(conn).tone }}>
                            {connectionStatusLabel(conn).text}
                          </span>
                          <span className="font-mono-num" style={{ color: "var(--ink-secondary)" }}>
                            {" "}· Last successful sync: {conn.last_synced_at ? new Date(conn.last_synced_at).toLocaleString() : "never"}
                          </span>
                        </p>
                        {(conn.last_error || conn.latestSync?.error) && conn.liveSync && (
                          <p className="mt-1 break-words text-xs" style={{ color: "var(--status-danger)" }}>
                            {conn.last_error || conn.latestSync?.error}
                          </p>
                        )}
                      </>
                    );
                  }}
                  renderActions={(c) => {
                    const conn = c as ConnectionItem;
                    return (
                      <>
                      {conn.status === "needs_reauth" && CHANNEL_PROVIDER[conn.channel] && (
                        <button
                          type="button"
                          onClick={() => void handleStartOAuth(CHANNEL_PROVIDER[conn.channel]!)}
                          className="btn-teal text-xs"
                        >
                          <SignIn size={14} aria-hidden="true" /> Reconnect
                        </button>
                      )}
                      {conn.liveSync && conn.status !== "needs_reauth" && (
                        <button
                          type="button"
                          disabled={conn.latestSync?.status === "queued" || conn.latestSync?.status === "running"}
                          onClick={() =>
                            void run(`Sync started for ${conn.account_name}. Status updates here when it finishes.`, () =>
                              apiFetch(`/api/w/${workspace.id}/connections/${conn.id}/sync`, { method: "POST" }),
                            )
                          }
                          className="btn-secondary text-xs"
                        >
                          <ArrowsClockwise size={14} aria-hidden="true" /> Sync now
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Remove ${conn.account_name}`}
                        onClick={() =>
                          void run("Connection removed", () =>
                            apiFetch(`/api/w/${workspace.id}/connections/${conn.id}`, { method: "DELETE" }),
                          )
                        }
                        className="btn-secondary px-2.5"
                      >
                        <Trash size={14} aria-hidden="true" />
                      </button>
                      </>
                    );
                  }}
                />
              </div>
            )}
          </section>
        </div>
      )}

      {activeTab === "brands" && (
        <BrandsPanel
          workspaceId={workspace.id}
          workspaceName={workspace.name}
          role={workspace.role}
          connections={connections}
          onChanged={loadAll}
          refreshWorkspaces={refreshWorkspaces}
        />
      )}

      {/* TAB 2: TEAM MEMBERS & SCOPED INVITES */}
      {activeTab === "team" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(`Created invite link for ${inviteEmail}`, async () => {
                const res = await apiFetch<{ inviteUrl: string }>(`/api/w/${workspace.id}/invites`, {
                  method: "POST",
                  body: JSON.stringify({
                    email: inviteEmail,
                    role: inviteRole,
                    scopeType: inviteScope,
                    scopeValues:
                      inviteScope === "label"
                        ? [inviteLabelMatch]
                        : inviteScope === "workspaces"
                          ? [workspace.id]
                          : [],
                  }),
                });
                setLastInviteUrl(res.inviteUrl);
                setInviteEmail("");
              });
            }}
            className="studio-surface space-y-4 p-5"
          >
            <h2 className="font-display text-lg font-medium">Invite Team Member or Client</h2>
            <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              Pin client stakeholders strictly to this workspace as <strong>Viewer</strong>, or invite agency buyers across workspaces sharing a Label.
            </p>
            <div>
              <label htmlFor="inv-email" className="mb-1 block text-xs font-semibold">Email address</label>
              <input id="inv-email" type="email" required className="studio-input" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="inv-role" className="mb-1 block text-xs font-semibold">Role</label>
                <select id="inv-role" className="studio-input text-sm" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as typeof inviteRole)}>
                  <option value="admin">Admin (Approve &amp; Manage)</option>
                  <option value="editor">Editor (Media Buyer / Draft)</option>
                  <option value="viewer">Viewer (Client Read-Only)</option>
                </select>
              </div>
              <div>
                <label htmlFor="inv-scope" className="mb-1 block text-xs font-semibold">Workspace Scope</label>
                <select id="inv-scope" className="studio-input text-sm" value={inviteScope} onChange={(e) => setInviteScope(e.target.value as typeof inviteScope)}>
                  <option value="workspaces">This workspace only</option>
                  <option value="label">All workspaces with Label</option>
                  <option value="all">All org workspaces</option>
                </select>
              </div>
            </div>
            {inviteScope === "label" && (
              <div>
                <label htmlFor="inv-label" className="mb-1 block text-xs font-semibold">Matching Workspace Label</label>
                <input id="inv-label" type="text" required className="studio-input" value={inviteLabelMatch} onChange={(e) => setInviteLabelMatch(e.target.value)} />
              </div>
            )}
            <button type="submit" className="btn-primary w-full">
              <UserPlus size={18} aria-hidden="true" />
              Generate Scoped Invite Link
            </button>

            {lastInviteUrl && (
              <div className="studio-sunken space-y-2 p-3 text-xs">
                <p className="font-semibold">Single-use 72h Invite URL</p>
                <p className="break-all font-mono-num" style={{ color: "var(--ink-secondary)" }}>{lastInviteUrl}</p>
                <button type="button" onClick={() => void navigator.clipboard.writeText(lastInviteUrl)} className="btn-secondary text-xs">
                  <Copy size={14} aria-hidden="true" /> Copy Invite Link
                </button>
              </div>
            )}
          </form>

          <div className="space-y-4">
            <section className="studio-surface p-5">
              <h2 className="font-display text-lg font-medium">Workspace Members ({members.length})</h2>
              <ul className="mt-3 space-y-2">
                {members.map((m) => (
                  <li key={m.id} className="studio-sunken flex items-center justify-between gap-3 p-3 text-sm">
                    <div>
                      <p className="font-semibold">{m.display_name}</p>
                      <p className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                        {m.email} · {m.role}
                      </p>
                    </div>
                    {m.role !== "owner" && (
                      <button
                        type="button"
                        onClick={() =>
                          void run(`Revoked access for ${m.email}`, () =>
                            apiFetch(`/api/w/${workspace.id}/members/${m.id}`, { method: "DELETE" }),
                          )
                        }
                        className="btn-danger min-h-[38px] px-3 text-xs"
                      >
                        Revoke
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>

            <section className="studio-surface p-5">
              <h2 className="font-display text-base font-medium">Pending Invitations ({invites.length})</h2>
              {invites.length === 0 ? (
                <p className="mt-2 text-xs" style={{ color: "var(--ink-secondary)" }}>No pending invitations.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {invites.map((inv) => (
                    <li key={inv.id} className="studio-sunken flex items-center justify-between gap-2 p-3 text-xs">
                      <div>
                        <p className="font-semibold">{inv.email}</p>
                        <p className="font-mono-num" style={{ color: "var(--ink-secondary)" }}>
                          {inv.role} · {inv.scope_type} · expires {inv.expires_at.slice(0, 10)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void run("Revoked pending invite", () =>
                            apiFetch(`/api/w/${workspace.id}/invites/${inv.id}`, { method: "DELETE" }),
                          )
                        }
                        className="btn-secondary min-h-[36px] px-2.5 text-xs"
                      >
                        Revoke
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      )}

      {/* TAB 3: REMOTE MCP (CLAUDE/CHATGPT/GEMINI) & BYOK KEYS */}
      {activeTab === "mcp" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="studio-surface space-y-4 p-5">
            <h2 className="font-display text-lg font-medium">Connect Your Existing AI Subscriptions</h2>
            <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
              Add this Streamable HTTP Remote MCP URL to <strong>Claude Custom Connectors</strong>, <strong>ChatGPT MCP Connectors</strong>, or <strong>Gemini CLI</strong>. During OAuth 2.1 login, you select the exact workspaces that AI client may access.
            </p>
            <div className="studio-sunken flex items-center justify-between gap-2 p-3 font-mono-num text-xs">
              <span className="truncate">{mcpEndpoint}</span>
              <button
                type="button"
                onClick={() => void navigator.clipboard.writeText(mcpEndpoint)}
                className="btn-secondary min-h-[36px] shrink-0 px-2.5 text-xs"
              >
                <Copy size={14} aria-hidden="true" /> Copy URL
              </button>
            </div>
            <div>
              <h3 className="text-sm font-semibold">Active MCP OAuth Tokens ({mcpTokens.length})</h3>
              {mcpTokens.length === 0 ? (
                <p className="mt-1 text-xs" style={{ color: "var(--ink-secondary)" }}>
                  No external LLM clients connected yet.
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {mcpTokens.map((t) => (
                    <li key={t.id} className="studio-sunken flex items-center justify-between gap-2 p-3 text-xs">
                      <div>
                        <p className="font-semibold">{t.client_name} ({t.scope})</p>
                        <p className="font-mono-num" style={{ color: "var(--ink-secondary)" }}>
                          Pinned to {t.allowedWorkspaceIds.length} workspace(s)
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void run("Revoked MCP OAuth token", () =>
                            apiFetch(`/api/mcp/tokens/${t.id}`, { method: "DELETE" }),
                          )
                        }
                        className="btn-danger min-h-[36px] px-2.5 text-xs"
                      >
                        Revoke
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(`Saved encrypted ${byokProvider} API key`, async () => {
                await apiFetch(`/api/w/${workspace.id}/byok`, {
                  method: "POST",
                  body: JSON.stringify({ provider: byokProvider, label: byokLabel, apiKey: byokSecret }),
                });
                setByokSecret("");
              });
            }}
            className="studio-surface space-y-4 p-5"
          >
            <h2 className="font-display text-lg font-medium">BYOK LLM Keys (Background Tagging &amp; In-App)</h2>
            <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              Used for Gemini Flash creative auto-tagging and optional in-app AI Gateway routing. Encrypted with this workspace&rsquo;s DEK.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="byok-prov" className="mb-1 block text-xs font-semibold">Provider</label>
                <select id="byok-prov" className="studio-input text-sm" value={byokProvider} onChange={(e) => setByokProvider(e.target.value as typeof byokProvider)}>
                  <option value="gemini">Google Gemini (Vision Tagger)</option>
                  <option value="anthropic">Anthropic Claude</option>
                  <option value="openai">OpenAI</option>
                  <option value="openrouter">OpenRouter</option>
                </select>
              </div>
              <div>
                <label htmlFor="byok-lbl" className="mb-1 block text-xs font-semibold">Label</label>
                <input id="byok-lbl" type="text" required className="studio-input text-sm" value={byokLabel} onChange={(e) => setByokLabel(e.target.value)} />
              </div>
            </div>
            <div>
              <label htmlFor="byok-sec" className="mb-1 block text-xs font-semibold">API Key</label>
              <input id="byok-sec" type="password" required placeholder="Paste API key..." className="studio-input text-sm" value={byokSecret} onChange={(e) => setByokSecret(e.target.value)} />
            </div>
            <button type="submit" className="btn-teal w-full">Save Encrypted Key</button>

            {byokKeys.length > 0 && (
              <ul className="space-y-2 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
                {byokKeys.map((k) => (
                  <li key={k.id} className="studio-sunken flex items-center justify-between p-2.5 text-xs">
                    <span>
                      <strong>{k.provider}</strong> ({k.label}) · <code className="font-mono-num">{k.key_hint}</code>
                    </span>
                    <button
                      type="button"
                      aria-label={`Delete ${k.provider} key`}
                      onClick={() =>
                        void run("Removed BYOK key", () =>
                          apiFetch(`/api/w/${workspace.id}/byok/${k.id}`, { method: "DELETE" }),
                        )
                      }
                      className="btn-secondary min-h-[34px] px-2"
                    >
                      <Trash size={14} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </form>
        </div>
      )}

      {/* TAB 4: GUARDRAILS & LABELED WORKSPACE PROFILE */}
      {activeTab === "guardrails" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run("Updated workspace profile and labels", async () => {
                await apiFetch(`/api/w/${workspace.id}`, {
                  method: "PATCH",
                  body: JSON.stringify({ name: wsName, labels: wsLabels }),
                });
                await refreshWorkspaces();
              });
            }}
            className="studio-surface space-y-4 p-5"
          >
            <h2 className="font-display text-lg font-medium">Workspace Profile &amp; Labels</h2>
            <div>
              <label htmlFor="ws-edit-name" className="mb-1 block text-xs font-semibold">Workspace Name</label>
              <input id="ws-edit-name" type="text" required className="studio-input" value={wsName} onChange={(e) => setWsName(e.target.value)} />
            </div>
            <div>
              <p className="mb-1.5 text-xs font-semibold">Active Labels</p>
              <div className="flex flex-wrap gap-2">
                {wsLabels.map((lbl) => (
                  <span key={lbl.name} className="inline-flex items-center gap-1">
                    <LabelPill label={lbl} />
                    <button
                      type="button"
                      aria-label={`Remove label ${lbl.name}`}
                      onClick={() => setWsLabels((prev) => prev.filter((x) => x.name !== lbl.name))}
                      className="text-xs underline"
                      style={{ color: "var(--ink-secondary)" }}
                    >
                      &times;
                    </button>
                  </span>
                ))}
              </div>
              <div className="mt-3 flex gap-2">
                <label htmlFor="add-lbl" className="sr-only">New label name</label>
                <input
                  id="add-lbl"
                  type="text"
                  placeholder="Add label (e.g., Retainer, JP)"
                  className="studio-input flex-1 text-sm"
                  value={addLabelName}
                  onChange={(e) => setAddLabelName(e.target.value)}
                />
                <label htmlFor="add-lbl-tone" className="sr-only">New label color</label>
                <select
                  id="add-lbl-tone"
                  className="studio-input w-28 text-sm"
                  value={addLabelTone}
                  onChange={(e) => setAddLabelTone(e.target.value as WorkspaceLabel["tone"])}
                >
                  <option value="teal">Teal</option>
                  <option value="orange">Orange</option>
                  <option value="ochre">Ochre</option>
                  <option value="plum">Plum</option>
                  <option value="stone">Stone</option>
                </select>
                <button
                  type="button"
                  onClick={() => {
                    if (!addLabelName.trim()) return;
                    setWsLabels((prev) => [...prev, { name: addLabelName.trim(), tone: addLabelTone }]);
                    setAddLabelName("");
                  }}
                  className="btn-secondary"
                >
                  Add
                </button>
              </div>
            </div>
            <button type="submit" className="btn-teal w-full">Save Profile &amp; Labels</button>
          </form>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run("Updated spend caps and naming guardrails", () =>
                apiFetch(`/api/w/${workspace.id}/guardrails`, {
                  method: "PATCH",
                  body: JSON.stringify({
                    maxDailyBudget: Number(maxDailyBudget),
                    maxBudgetChangePct: Number(maxChangePct),
                    namingPattern,
                    mandatoryUtmTemplate: utmTemplate,
                  }),
                }),
              );
            }}
            className="studio-surface space-y-4 p-5"
          >
            <h2 className="font-display text-lg font-medium">Spend Caps &amp; Campaign Guardrails</h2>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="guard-max-day" className="mb-1 block text-xs font-semibold">Max Daily Budget ({workspace.currency})</label>
                <input id="guard-max-day" type="number" min="1" required className="studio-input" value={maxDailyBudget} onChange={(e) => setMaxDailyBudget(e.target.value)} />
              </div>
              <div>
                <label htmlFor="guard-max-pct" className="mb-1 block text-xs font-semibold">Max Single-Edit Increase (%)</label>
                <input id="guard-max-pct" type="number" min="1" max="200" required className="studio-input" value={maxChangePct} onChange={(e) => setMaxChangePct(e.target.value)} />
              </div>
            </div>
            <div>
              <label htmlFor="guard-name" className="mb-1 block text-xs font-semibold">Standardized Naming Convention</label>
              <input id="guard-name" type="text" required className="studio-input font-mono-num text-xs" value={namingPattern} onChange={(e) => setNamingPattern(e.target.value)} />
            </div>
            <div>
              <label htmlFor="guard-utm" className="mb-1 block text-xs font-semibold">Mandatory UTM Template</label>
              <input id="guard-utm" type="text" required className="studio-input font-mono-num text-xs" value={utmTemplate} onChange={(e) => setUtmTemplate(e.target.value)} />
            </div>
            <button type="submit" className="btn-primary w-full">Save Guardrail Policy</button>
          </form>
        </div>
      )}

      {/* OAuth Discovered Account Picker Modal */}
      {pendingPick && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Select accounts to connect"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => {
            setPendingPick(null);
            setParams({ tab: "connections" }, { replace: true });
          }}
        >
          <div
            className="studio-surface max-h-[85vh] w-full max-w-lg space-y-4 overflow-y-auto p-6"
            style={{ boxShadow: "var(--overlay-shadow)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-xl font-medium">
                  Select {pendingPick.provider.toUpperCase()} Accounts
                </h2>
                <p className="mt-0.5 text-xs" style={{ color: "var(--ink-secondary)" }}>
                  Choose which ad accounts, pages, or analytics properties to connect to{" "}
                  <strong>{workspace.name}</strong>.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close account picker"
                onClick={() => {
                  setPendingPick(null);
                  setParams({ tab: "connections" }, { replace: true });
                }}
                className="btn-secondary min-h-[44px] w-[44px] p-0"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            {pendingPick.accounts.length === 0 ? (
              <p className="studio-sunken p-4 text-sm" style={{ color: "var(--ink-secondary)" }}>
                No ad accounts, pages, or properties were returned for this login. Confirm your user has access to at least one account and try again.
              </p>
            ) : (
              <div className="space-y-2">
                {pendingPick.accounts.map((acc) => {
                  const key = `${acc.channel}:${acc.accountId}`;
                  const checked = Boolean(selectedKeys[key]);
                  return (
                    <label
                      key={key}
                      className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border p-3"
                      style={{
                        borderColor: checked ? "var(--brand-teal)" : "var(--border-subtle)",
                        backgroundColor: checked ? "var(--brand-teal-tint)" : "var(--bg-surface)",
                      }}
                    >
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedKeys((prev) => ({ ...prev, [key]: e.target.checked }))
                          }
                          className="h-4 w-4 accent-[var(--brand-teal)]"
                        />
                        <div>
                          <p className="text-sm font-semibold">{acc.accountName}</p>
                          <p className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                            {acc.subtitle || acc.channel} · {acc.accountId}
                          </p>
                        </div>
                      </div>
                      <CheckSquare
                        size={18}
                        aria-hidden="true"
                        style={{ color: checked ? "var(--brand-teal)" : "var(--ink-secondary)" }}
                      />
                    </label>
                  );
                })}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setPendingPick(null);
                  setParams({ tab: "connections" }, { replace: true });
                }}
                className="btn-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={confirmingPick || pendingPick.accounts.length === 0}
                onClick={() => void handleConfirmOAuthPick()}
                className="btn-primary"
              >
                {confirmingPick ? "Connecting..." : "Connect Selected Accounts"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
