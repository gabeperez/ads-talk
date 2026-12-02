import { type Context, Hono, type Next } from "hono";
import { z } from "zod";
import { CONNECTOR_CATALOG, getConnectorMeta } from "../connectors/base.ts";
import {
  activatePlan,
  approvePlan,
  draftOnlyMessage,
  LaunchError,
  pauseAllLaunchedCampaigns,
  pausePlan,
  recoverPlanLaunch,
  STALE_LAUNCH_MS,
  type LaunchDeps,
  type MetaExecutionRecord,
} from "../connectors/campaign-executor.ts";
import { metaAdsManagerCampaignUrl } from "../connectors/adapters/meta-graph.ts";
import { ingestCsvPayload } from "../connectors/csv-ingester.ts";
import { hasLiveSync } from "../connectors/adapters/index.ts";
import { saveConnection } from "../connectors/connections.ts";
import { tagCreativeAsset } from "../core/creative-tagger.ts";
import {
  createId,
  hashPassword,
  randomToken,
  sha256Hex,
  verifyPassword,
} from "../core/crypto.ts";
import { composeDashboardFromPrompt, DashboardSpecSchema } from "../core/dashboard-spec.ts";
import { buildApprovalDiff, CampaignSpecSchema, evaluateGuardrails, isLaunchableChannel } from "../core/guardrails.ts";
import {
  detectThreeDayFatigue,
  explainMetricChange,
  getAudienceBreakdowns,
  getTopCreatives,
  querySemanticMetrics,
} from "../core/semantic.ts";
import { ensureD1Schema } from "../core/schema-bootstrap.ts";
import { resolveCreativeMedia } from "../connectors/creative-media.ts";
import type { ChannelId, EnvBindings, WorkspaceLabel, WorkspaceRole } from "../core/types.ts";
import { AccessDeniedError, NotFoundError, WorkspaceDB } from "../core/workspace-db.ts";
import {
  clearLoginFailures,
  consumeAccountToken,
  deleteConnectionsForPlatformUser,
  deleteUserAccount,
  deleteWorkspaceCompletely,
  EMAIL_VERIFY_TTL_MS,
  getDummyPasswordHash,
  getLoginFailureCount,
  issueAccountToken,
  LOGIN_FAILURES_BEFORE_CAPTCHA,
  parseMetaSignedRequest,
  PASSWORD_RESET_TTL_MS,
  recordLoginFailure,
} from "./accounts.ts";
import {
  clearSessionCookies,
  SESSION_TTL_SEC,
  setSessionCookie,
  csrfOriginCheck,
  getSessionTokenHash,
  getSessionUser,
  getVault,
  openWorkspaceForUser,
  parseCookie,
  requireUser,
  securityHeadersMiddleware,
  verifyTurnstile,
} from "./auth.ts";
import { handleInboundEmail } from "./email-handler.ts";
import { inviteEmail, isMailerConfigured, passwordResetEmail, sendMail, verifyEmailMessage } from "./mailer.ts";
import { rateLimitMiddleware } from "./rate-limit.ts";
import {
  getBaseUrl,
  handleAuthorizationServerMetadata,
  handleMcpMethodNotAllowed,
  handleMcpRpc,
  handleOAuthAuthorizeGet,
  handleOAuthAuthorizePost,
  handleOAuthRegister,
  handleOAuthRevoke,
  handleOAuthToken,
  handleProtectedResourceMetadata,
  listUserMcpGrants,
  revokeUserMcpGrant,
} from "./mcp-server.ts";
import {
  getOAuthProvidersStatus,
  handleConfirmPendingOAuthSelection,
  handleGetPendingOAuthSelection,
  handlePlatformOAuthCallback,
  handlePlatformOAuthStart,
} from "./platform-oauth.ts";
import { dispatchScheduledSyncs, isoDaysAgo, loadLatestSyncRuns, startConnectionSync } from "./sync-dispatch.ts";
import { SyncWorkflow } from "./sync-workflow.ts";
import { buildCampaignDetail, buildReport, daysInclusive } from "../core/report.ts";
import { BRAND_COLORS } from "../core/brand-types.ts";
import {
  applyBrandSuggestions,
  assignBrand,
  BrandNameTakenError,
  brandSuggestionsFor,
  createBrand,
  deleteBrand,
  listBrands,
  parentNameOf,
  updateBrand,
} from "../core/brands.ts";
import { BrandWorkspaceError, createWorkspaceFromBrand } from "./brand-workspace.ts";
import { WorkspaceAgent } from "./workspace-agent.ts";

export { SyncWorkflow, WorkspaceAgent };

export const app = new Hono<{ Bindings: EnvBindings }>();

// Enforce canonical HTTPS + non-www redirect if an HTTP or www request reaches the Worker directly.
app.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (!isLocal) {
    const isHttp = url.protocol === "http:";
    const isWww = url.hostname === "www.ads.gabe.social";
    if (isHttp || isWww) {
      url.protocol = "https:";
      if (isWww) url.hostname = "ads.gabe.social";
      return c.redirect(url.toString(), 301);
    }
  }
  return next();
});

app.use("*", securityHeadersMiddleware);
app.use("*", csrfOriginCheck);
app.use("*", rateLimitMiddleware);
app.use("*", async (c, next) => {
  if (c.env.DB) {
    await ensureD1Schema(c.env.DB);
  }
  return next();
});

// Connecting ad platforms and approving or activating spend need a confirmed email address.
// The gate only applies once email delivery is configured, otherwise nobody could confirm.
const requireVerifiedEmail = async (c: Context<{ Bindings: EnvBindings }>, next: Next) => {
  if (c.req.method !== "POST" || !isMailerConfigured(c.env)) return next();
  const user = await getSessionUser(c);
  if (user && !user.emailVerified) {
    return c.json(
      {
        error: "Confirm your email address first. Use the link we sent you, or resend it from the banner.",
        code: "email_unverified",
      },
      403,
    );
  }
  return next();
};
app.use("/api/w/:wsId/oauth/:provider/start", requireVerifiedEmail);
app.use("/api/w/:wsId/plans/:planId/approve", requireVerifiedEmail);
app.use("/api/w/:wsId/plans/:planId/activate", requireVerifiedEmail);

// Runs work after the response when a Worker execution context exists, inline otherwise (tests).
function runInBackground(c: Context<{ Bindings: EnvBindings }>, work: Promise<unknown>) {
  const guarded = work.catch((err) =>
    console.error(JSON.stringify({ level: "error", message: "background task failed", error: String(err) })),
  );
  try {
    c.executionCtx.waitUntil(guarded);
  } catch {
    return guarded;
  }
  return Promise.resolve();
}

function waitUntilFor(c: Context<{ Bindings: EnvBindings }>): ((p: Promise<unknown>) => void) | undefined {
  try {
    const ctx = c.executionCtx;
    return (p) => ctx.waitUntil(p);
  } catch {
    return undefined;
  }
}

async function sendVerificationEmail(c: Context<{ Bindings: EnvBindings }>, userId: string, email: string) {
  const raw = await issueAccountToken(c.env.DB, userId, "email_verify", EMAIL_VERIFY_TTL_MS);
  return sendMail(c.env, verifyEmailMessage(email, `${getBaseUrl(c)}/api/auth/link/verify?token=${encodeURIComponent(raw)}`));
}

app.onError((err, c) => {
  if (err instanceof AccessDeniedError) {
    return c.json({ error: err.message }, 403);
  }
  if (err instanceof NotFoundError) {
    return c.json({ error: err.message }, 404);
  }
  if (err instanceof z.ZodError) {
    return c.json({ error: "Validation failed", details: err.flatten() }, 400);
  }
  if (err instanceof BrandNameTakenError) {
    return c.json({ error: err.message }, 409);
  }
  if (err instanceof BrandWorkspaceError) {
    return c.json({ error: err.message }, 400);
  }
  console.error(JSON.stringify({ level: "error", message: err.message }));
  return c.json({ error: err.message || "Internal server error" }, 500);
});

// ---------------------------------------------------------------------------
// 1. OAuth 2.1 Discovery & Remote MCP Server (Claude, ChatGPT, Gemini CLI)
// ---------------------------------------------------------------------------
app.get("/.well-known/oauth-protected-resource", handleProtectedResourceMetadata);
app.get("/.well-known/oauth-protected-resource/mcp", handleProtectedResourceMetadata);
app.get("/.well-known/oauth-authorization-server", handleAuthorizationServerMetadata);
app.post("/oauth/register", handleOAuthRegister);
app.get("/oauth/authorize", handleOAuthAuthorizeGet);
app.post("/oauth/authorize", handleOAuthAuthorizePost);
app.post("/oauth/token", handleOAuthToken);
app.post("/oauth/revoke", handleOAuthRevoke);
app.post("/mcp", handleMcpRpc);
app.get("/mcp", handleMcpMethodNotAllowed);
app.delete("/mcp", handleMcpMethodNotAllowed);

// ---------------------------------------------------------------------------
// 2. Public Config, Health & Legal Callbacks (Meta Data Deletion)
// ---------------------------------------------------------------------------
app.get("/api/health", (c) => c.json({ ok: true, service: "ads-talk", version: "1.0.0" }));

app.get("/api/config", (c) => {
  return c.json({
    appName: "Ads Talk",
    appMode: c.env.APP_MODE || "self_hosted",
    allowPublicSignup: (c.env.ALLOW_PUBLIC_SIGNUP ?? "true") !== "false",
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || null,
    ingestEmailDomain: c.env.INGEST_EMAIL_DOMAIN || "ingest.gabe.social",
    mcpEndpoint: `${getBaseUrl(c)}/mcp`,
    connectors: CONNECTOR_CATALOG,
  });
});

async function readSignedRequest(c: Context<{ Bindings: EnvBindings }>): Promise<string | null> {
  const type = c.req.header("content-type") || "";
  try {
    if (type.includes("application/json")) {
      const body = (await c.req.json()) as { signed_request?: unknown };
      return typeof body.signed_request === "string" ? body.signed_request : null;
    }
    const form = await c.req.parseBody();
    return typeof form.signed_request === "string" ? form.signed_request : null;
  } catch {
    return null;
  }
}

// Meta Data Deletion Callback: verifies signed_request, deletes every connection that Meta user
// authorized (credentials included), and returns a status URL plus confirmation code.
app.post("/api/legal/meta-data-deletion", async (c) => {
  if (!c.env.META_APP_SECRET) return c.json({ error: "Meta app secret is not configured" }, 503);
  const parsed = await parseMetaSignedRequest(await readSignedRequest(c), c.env.META_APP_SECRET);
  if (!parsed.ok) return c.json({ error: `Invalid signed_request (${parsed.reason})` }, 400);

  const confirmationCode = createId().toUpperCase().slice(0, 20);
  const requestId = createId("ddr");
  const userHash = await sha256Hex(`meta:${parsed.payload.user_id}`);
  await c.env.DB.prepare(
    `INSERT INTO data_deletion_requests (id, provider, confirmation_code, platform_user_hash, status) VALUES (?, 'meta', ?, ?, 'received')`,
  )
    .bind(requestId, confirmationCode, userHash)
    .run();

  try {
    const deleted = await deleteConnectionsForPlatformUser(
      c.env.DB,
      "meta",
      parsed.payload.user_id,
      "Meta data deletion request",
    );
    await c.env.DB.prepare(
      `UPDATE data_deletion_requests SET status = 'completed', connections_deleted = ?, completed_at = ? WHERE id = ?`,
    )
      .bind(deleted, new Date().toISOString(), requestId)
      .run();
  } catch (err) {
    console.error(JSON.stringify({ level: "error", message: "meta data deletion failed", requestId, error: String(err) }));
    await c.env.DB.prepare(`UPDATE data_deletion_requests SET status = 'failed', detail = ? WHERE id = ?`)
      .bind("Deletion hit an error and will be retried by an operator.", requestId)
      .run();
  }

  return c.json({
    url: `${getBaseUrl(c)}/data-deletion?code=${confirmationCode}`,
    confirmation_code: confirmationCode,
  });
});

// Meta Deauthorize Callback: the person removed the app on Facebook, so the stored tokens are
// dead. Remove those connections and their credentials.
app.post("/api/legal/meta-deauthorize", async (c) => {
  if (!c.env.META_APP_SECRET) return c.json({ error: "Meta app secret is not configured" }, 503);
  const parsed = await parseMetaSignedRequest(await readSignedRequest(c), c.env.META_APP_SECRET);
  if (!parsed.ok) return c.json({ error: `Invalid signed_request (${parsed.reason})` }, 400);
  const removed = await deleteConnectionsForPlatformUser(
    c.env.DB,
    "meta",
    parsed.payload.user_id,
    "the person removed Ads Talk from their Facebook settings",
  );
  return c.json({ ok: true, removed });
});

// Public status for the /data-deletion?code= page. Codes are random and unguessable.
app.get("/api/legal/data-deletion/:code", async (c) => {
  const code = c.req.param("code").trim().toUpperCase();
  if (!/^[A-Z0-9]{8,40}$/.test(code)) return c.json({ error: "Unknown confirmation code" }, 404);
  const row = await c.env.DB.prepare(
    `SELECT provider, status, connections_deleted, detail, created_at, completed_at
     FROM data_deletion_requests WHERE confirmation_code = ?`,
  )
    .bind(code)
    .first<{
      provider: string;
      status: string;
      connections_deleted: number;
      detail: string | null;
      created_at: string;
      completed_at: string | null;
    }>();
  if (!row) return c.json({ error: "Unknown confirmation code" }, 404);
  return c.json({
    request: {
      confirmationCode: code,
      provider: row.provider,
      status: row.status,
      connectionsDeleted: row.connections_deleted,
      detail: row.detail,
      requestedAt: row.created_at,
      completedAt: row.completed_at,
    },
  });
});

// ---------------------------------------------------------------------------
// 3. Authentication (Signup, Login, Logout, Current User)
// ---------------------------------------------------------------------------
const SignupSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(8).max(128),
  displayName: z.string().min(1).max(80),
  orgName: z.string().min(1).max(80).optional(),
  firstWorkspaceName: z.string().min(1).max(80).optional(),
  firstWorkspaceLabel: z.string().max(32).optional(),
  currency: z.string().length(3).default("USD"),
  timezone: z.string().min(2).max(60).default("UTC"),
  inviteToken: z.string().optional(),
  turnstileToken: z.string().optional(),
});

app.post("/api/auth/signup", async (c) => {
  const body = SignupSchema.parse(await c.req.json());
  const email = body.email.trim().toLowerCase();

  const publicAllowed = (c.env.ALLOW_PUBLIC_SIGNUP ?? "true") !== "false";
  if (!publicAllowed && !body.inviteToken) {
    return c.json({ error: "Public signup is disabled on this self-hosted instance. Use an invite link." }, 403);
  }

  const turnstileOk = await verifyTurnstile(c.env, body.turnstileToken, c.req.header("cf-connecting-ip"));
  if (!turnstileOk) {
    return c.json({ error: "Human verification failed. Please retry Turnstile." }, 400);
  }

  const existing = await c.env.DB.prepare(`SELECT id FROM users WHERE email = ?`)
    .bind(email)
    .first<{ id: string }>();
  if (existing) {
    return c.json({ error: "An account with this email already exists." }, 409);
  }

  const userId = createId("usr");
  const passwordHash = await hashPassword(body.password);
  await c.env.DB.prepare(`INSERT INTO users (id, email, password_hash, display_name) VALUES (?, ?, ?, ?)`)
    .bind(userId, email, passwordHash, body.displayName.trim())
    .run();

  let defaultWorkspaceId: string | null = null;

  // If signing up via a Team Invite, attach the user to the invited workspace(s).
  if (body.inviteToken) {
    defaultWorkspaceId = await acceptInviteForUser(c.env.DB, body.inviteToken, userId, email);
  }

  // Otherwise bootstrap an Organization and first Labeled Workspace.
  if (!defaultWorkspaceId) {
    const orgId = createId("org");
    await c.env.DB.prepare(`INSERT INTO organizations (id, name, owner_user_id) VALUES (?, ?, ?)`)
      .bind(orgId, (body.orgName || `${body.displayName}'s Studio`).trim(), userId)
      .run();

    const ws = await createWorkspaceRecord({
      db: c.env.DB,
      vault: getVault(c.env),
      orgId,
      ownerUserId: userId,
      name: (body.firstWorkspaceName || "Primary Workspace").trim(),
      labels: body.firstWorkspaceLabel
        ? [{ name: body.firstWorkspaceLabel.trim(), tone: "teal" }]
        : [{ name: "Agency", tone: "teal" }],
      currency: body.currency.toUpperCase(),
      timezone: body.timezone,
    });
    defaultWorkspaceId = ws.id;
  }

  const rawSession = randomToken(32);
  const tokenHash = await sha256Hex(rawSession);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();
  await c.env.DB.prepare(`INSERT INTO sessions (id, token_hash, user_id, expires_at) VALUES (?, ?, ?, ?)`)
    .bind(createId("ses"), tokenHash, userId, expiresAt)
    .run();

  const verificationEmailQueued = isMailerConfigured(c.env);
  if (verificationEmailQueued) {
    await runInBackground(c, sendVerificationEmail(c, userId, email));
  }

  setSessionCookie(c, rawSession);
  return c.json(
    {
      user: { id: userId, email, displayName: body.displayName.trim(), emailVerified: false },
      defaultWorkspaceId,
      verificationEmailQueued,
    },
    201,
  );
});

app.post("/api/auth/login", async (c) => {
  const body = z
    .object({
      email: z.string().email(),
      password: z.string().min(1).max(256),
      turnstileToken: z.string().optional(),
    })
    .parse(await c.req.json());

  const email = body.email.trim().toLowerCase();
  const captchaEnabled = Boolean(c.env.TURNSTILE_SECRET_KEY);

  // After repeated failures for this email, require a Turnstile check before trying the password.
  const failures = captchaEnabled ? await getLoginFailureCount(c.env.DB, email) : 0;
  if (failures >= LOGIN_FAILURES_BEFORE_CAPTCHA) {
    const human = body.turnstileToken
      ? await verifyTurnstile(c.env, body.turnstileToken, c.req.header("cf-connecting-ip"))
      : false;
    if (!human) {
      return c.json({ error: "Complete the human check to keep signing in.", captchaRequired: true }, 401);
    }
  }

  const user = await c.env.DB.prepare(
    `SELECT id, email, password_hash, display_name, email_verified_at FROM users WHERE email = ? AND deleted_at IS NULL`,
  )
    .bind(email)
    .first<{ id: string; email: string; password_hash: string; display_name: string; email_verified_at: string | null }>();

  // Always run PBKDF2 so response time does not reveal whether the account exists.
  const passwordOk = user
    ? await verifyPassword(body.password, user.password_hash)
    : (await verifyPassword(body.password, await getDummyPasswordHash()), false);

  if (!user || !passwordOk) {
    if (captchaEnabled) await recordLoginFailure(c.env.DB, email);
    return c.json(
      {
        error: "Invalid email or password",
        captchaRequired: captchaEnabled && failures + 1 >= LOGIN_FAILURES_BEFORE_CAPTCHA,
      },
      401,
    );
  }
  if (captchaEnabled && failures > 0) await clearLoginFailures(c.env.DB, email);

  const rawSession = randomToken(32);
  const tokenHash = await sha256Hex(rawSession);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();
  await c.env.DB.prepare(`INSERT INTO sessions (id, token_hash, user_id, expires_at) VALUES (?, ?, ?, ?)`)
    .bind(createId("ses"), tokenHash, user.id, expiresAt)
    .run();

  setSessionCookie(c, rawSession);
  return c.json({
    user: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      emailVerified: Boolean(user.email_verified_at),
    },
  });
});

app.post("/api/auth/logout", async (c) => {
  const cookie = c.req.header("cookie");
  const match = cookie?.match(/adstalk_session=([^;]+)/);
  if (match?.[1]) {
    const tokenHash = await sha256Hex(decodeURIComponent(match[1]));
    await c.env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(tokenHash).run();
  }
  clearSessionCookies(c);
  return c.json({ ok: true });
});

app.get("/api/auth/me", async (c) => {
  const user = await getSessionUser(c);
  if (!user) return c.json({ user: null, workspaces: [] });

  const workspaces = await listUserWorkspaces(c.env.DB, user.id);
  return c.json({ user, workspaces, emailDelivery: isMailerConfigured(c.env) });
});

// ---------------------------------------------------------------------------
// 3b. Password reset, email verification, password change & account deletion
// ---------------------------------------------------------------------------
const NewPasswordSchema = z.string().min(8).max(128);
const INVALID_RESET = "This reset link is invalid, already used, or expired. Request a new one.";

// Always 200 with the same body so the response never reveals whether an account exists.
app.post("/api/auth/password/forgot", async (c) => {
  const body = z.object({ email: z.string().email().max(200) }).parse(await c.req.json());
  const email = body.email.trim().toLowerCase();
  const resetBase = getBaseUrl(c);
  await runInBackground(
    c,
    (async () => {
      const user = await c.env.DB.prepare(`SELECT id FROM users WHERE email = ? AND deleted_at IS NULL`)
        .bind(email)
        .first<{ id: string }>();
      if (!user) return;
      const raw = await issueAccountToken(c.env.DB, user.id, "password_reset", PASSWORD_RESET_TTL_MS);
      await sendMail(c.env, passwordResetEmail(email, `${resetBase}/api/auth/link/reset?token=${encodeURIComponent(raw)}`));
    })(),
  );
  return c.json({
    ok: true,
    message: "If an account exists for that email, a reset link is on its way. It expires in 30 minutes.",
  });
});

// Email links land here first. The token moves into a short-lived HttpOnly cookie and the browser
// is sent to a clean SPA URL, so the token never reaches page-view pixels, history, or Referer.
// Nothing is consumed on GET, so mail scanners that prefetch links cannot burn the token.
const LINK_COOKIE = "adstalk_link";

function buildLinkCookie(value: string, secure: boolean, maxAgeSec: number): string {
  const attrs = [`${LINK_COOKIE}=${encodeURIComponent(value)}`, "Path=/api/auth", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSec}`];
  if (secure) attrs.push("Secure");
  return attrs.join("; ");
}

function readLinkToken(c: Context<{ Bindings: EnvBindings }>, purpose: "reset" | "verify"): string | null {
  const value = parseCookie(c.req.header("cookie"), LINK_COOKIE);
  if (!value || !value.startsWith(`${purpose}:`)) return null;
  return value.slice(purpose.length + 1);
}

app.get("/api/auth/link/:purpose", (c) => {
  const purpose = c.req.param("purpose");
  const token = c.req.query("token") || "";
  const secure = c.req.url.startsWith("https://");
  const target = purpose === "reset" ? "/reset-password" : purpose === "verify" ? "/verify-email" : null;
  if (!target || token.length < 10 || token.length > 200) return c.redirect("/login", 302);
  c.header("Set-Cookie", buildLinkCookie(`${purpose}:${token}`, secure, 60 * 60));
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(`${target}?link=1`, 302);
});

app.post("/api/auth/password/reset", async (c) => {
  const body = z
    .object({ token: z.string().min(10).max(200).optional(), password: NewPasswordSchema })
    .parse(await c.req.json());
  const token = body.token || readLinkToken(c, "reset");
  if (!token) return c.json({ error: INVALID_RESET }, 400);
  const userId = await consumeAccountToken(c.env.DB, token, "password_reset");
  if (!userId) return c.json({ error: INVALID_RESET }, 400);

  const user = await c.env.DB.prepare(`SELECT email FROM users WHERE id = ? AND deleted_at IS NULL`)
    .bind(userId)
    .first<{ email: string }>();
  if (!user) return c.json({ error: INVALID_RESET }, 400);

  const passwordHash = await hashPassword(body.password);
  const now = new Date().toISOString();
  // Receiving the reset email proves control of the inbox, so it also confirms the address.
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?`,
    ).bind(passwordHash, now, userId),
    c.env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId),
    c.env.DB.prepare(`DELETE FROM account_tokens WHERE user_id = ? AND purpose = 'password_reset'`).bind(userId),
  ]);
  await clearLoginFailures(c.env.DB, user.email);
  const secure = c.req.url.startsWith("https://");
  clearSessionCookies(c);
  c.header("Set-Cookie", buildLinkCookie("", secure, 0), { append: true });
  return c.json({ ok: true });
});

app.post("/api/auth/password/change", async (c) => {
  const user = await requireUser(c);
  const body = z
    .object({ currentPassword: z.string().min(1).max(256), newPassword: NewPasswordSchema })
    .parse(await c.req.json());
  const row = await c.env.DB.prepare(`SELECT password_hash FROM users WHERE id = ?`)
    .bind(user.id)
    .first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(body.currentPassword, row.password_hash))) {
    return c.json({ error: "Current password is incorrect" }, 400);
  }
  const currentSession = await getSessionTokenHash(c);
  const newHash = await hashPassword(body.newPassword);
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).bind(newHash, user.id),
    // Sign out every other device and keep the session making this request.
    c.env.DB.prepare(`DELETE FROM sessions WHERE user_id = ? AND token_hash != ?`).bind(user.id, currentSession ?? ""),
  ]);
  return c.json({ ok: true });
});

app.post("/api/auth/verify-email", async (c) => {
  const body = z
    .object({ token: z.string().min(10).max(200).optional() })
    .parse(await c.req.json().catch(() => ({})));
  const token = body.token || readLinkToken(c, "verify");
  const invalid = "This confirmation link is invalid, already used, or expired.";
  if (!token) return c.json({ error: invalid }, 400);
  const userId = await consumeAccountToken(c.env.DB, token, "email_verify");
  if (!userId) return c.json({ error: invalid }, 400);
  await c.env.DB.prepare(
    `UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ? AND deleted_at IS NULL`,
  )
    .bind(new Date().toISOString(), userId)
    .run();
  c.header("Set-Cookie", buildLinkCookie("", c.req.url.startsWith("https://"), 0));
  return c.json({ ok: true });
});

app.post("/api/auth/verify-email/resend", async (c) => {
  const user = await requireUser(c);
  if (user.emailVerified) return c.json({ ok: true, alreadyVerified: true });
  const result = await sendVerificationEmail(c, user.id, user.email);
  if (!result.sent) {
    return c.json({ error: "Email delivery is not available right now. Try again later." }, 503);
  }
  return c.json({ ok: true, sent: true });
});

// Deletes the signed-in account after re-checking the password.
app.post("/api/account/delete", async (c) => {
  const user = await requireUser(c);
  const body = z.object({ password: z.string().min(1).max(256) }).parse(await c.req.json());
  const row = await c.env.DB.prepare(`SELECT password_hash FROM users WHERE id = ?`)
    .bind(user.id)
    .first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(body.password, row.password_hash))) {
    return c.json({ error: "Password is incorrect" }, 400);
  }
  const summary = await deleteUserAccount(c.env, user.id, waitUntilFor(c));
  clearSessionCookies(c);
  return c.json({ ok: true, deletedWorkspaces: summary.deletedWorkspaceIds.length });
});

// ---------------------------------------------------------------------------
// 4. Labeled Workspaces CRUD
// ---------------------------------------------------------------------------
app.get("/api/workspaces", async (c) => {
  const user = await requireUser(c);
  const workspaces = await listUserWorkspaces(c.env.DB, user.id);
  return c.json({ workspaces });
});

const WorkspaceLabelSchema = z.object({
  name: z.string().min(1).max(32),
  tone: z.enum(["teal", "orange", "stone", "ochre", "plum"]).default("teal"),
});

app.post("/api/workspaces", async (c) => {
  const user = await requireUser(c);
  const body = z
    .object({
      name: z.string().min(2).max(80),
      labels: z.array(WorkspaceLabelSchema).max(6).default([{ name: "Client", tone: "teal" }]),
      currency: z.string().length(3).default("USD"),
      timezone: z.string().min(2).max(60).default("UTC"),
      monthlyBudgetTarget: z.number().positive().optional(),
      targetCpa: z.number().positive().optional(),
      targetRoas: z.number().positive().optional(),
    })
    .parse(await c.req.json());

  // Use user's owned org or create one automatically.
  let org = await c.env.DB.prepare(`SELECT id FROM organizations WHERE owner_user_id = ? LIMIT 1`)
    .bind(user.id)
    .first<{ id: string }>();
  if (!org) {
    const orgId = createId("org");
    await c.env.DB.prepare(`INSERT INTO organizations (id, name, owner_user_id) VALUES (?, ?, ?)`)
      .bind(orgId, `${user.displayName}'s Studio`, user.id)
      .run();
    org = { id: orgId };
  }

  const ws = await createWorkspaceRecord({
    db: c.env.DB,
    vault: getVault(c.env),
    orgId: org.id,
    ownerUserId: user.id,
    name: body.name.trim(),
    labels: body.labels,
    currency: body.currency.toUpperCase(),
    timezone: body.timezone,
    monthlyBudgetTarget: body.monthlyBudgetTarget,
    targetCpa: body.targetCpa,
    targetRoas: body.targetRoas,
  });

  return c.json({ workspace: ws }, 201);
});

app.patch("/api/w/:wsId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const body = z
    .object({
      name: z.string().min(2).max(80).optional(),
      labels: z.array(WorkspaceLabelSchema).max(6).optional(),
      currency: z.string().length(3).optional(),
      timezone: z.string().min(2).max(60).optional(),
      monthlyBudgetTarget: z.number().positive().nullable().optional(),
      targetCpa: z.number().positive().nullable().optional(),
      targetRoas: z.number().positive().nullable().optional(),
      targetMer: z.number().positive().nullable().optional(),
      allowedIngestSenders: z.array(z.string().min(3)).max(20).optional(),
    })
    .parse(await c.req.json());

  const sets: string[] = [];
  const params: unknown[] = [];
  if (body.name !== undefined) {
    sets.push("name = ?");
    params.push(body.name.trim());
  }
  if (body.labels !== undefined) {
    sets.push("labels_json = ?");
    params.push(JSON.stringify(body.labels));
  }
  if (body.currency !== undefined) {
    sets.push("currency = ?");
    params.push(body.currency.toUpperCase());
  }
  if (body.timezone !== undefined) {
    sets.push("timezone = ?");
    params.push(body.timezone);
  }
  if (body.monthlyBudgetTarget !== undefined) {
    sets.push("monthly_budget_target = ?");
    params.push(body.monthlyBudgetTarget);
  }
  if (body.targetCpa !== undefined) {
    sets.push("target_cpa = ?");
    params.push(body.targetCpa);
  }
  if (body.targetRoas !== undefined) {
    sets.push("target_roas = ?");
    params.push(body.targetRoas);
  }
  if (body.targetMer !== undefined) {
    sets.push("target_mer = ?");
    params.push(body.targetMer);
  }
  if (body.allowedIngestSenders !== undefined) {
    sets.push("allowed_ingest_senders_json = ?");
    params.push(JSON.stringify(body.allowedIngestSenders));
  }

  if (sets.length > 0) {
    await c.env.DB.prepare(`UPDATE workspaces SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...params, wdb.workspaceId)
      .run();
    await wdb.logAudit({
      action: "workspace.updated",
      resourceType: "workspace",
      resourceId: wdb.workspaceId,
      summary: "Updated workspace settings and labels",
      payload: body,
    });
  }

  return c.json({ ok: true });
});

// Owner-only workspace deletion. The caller re-types the workspace name and their password.
app.delete("/api/w/:wsId", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("owner");
  const body = z
    .object({ confirmName: z.string().min(1).max(120), password: z.string().min(1).max(256) })
    .parse(await c.req.json());
  const ws = await wdb.getWorkspace();
  if (body.confirmName.trim() !== ws.name.trim()) {
    return c.json({ error: "The workspace name you typed does not match" }, 400);
  }
  const row = await c.env.DB.prepare(`SELECT password_hash FROM users WHERE id = ?`)
    .bind(user.id)
    .first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(body.password, row.password_hash))) {
    return c.json({ error: "Password is incorrect" }, 400);
  }
  await deleteWorkspaceCompletely(c.env, wdb.workspaceId, waitUntilFor(c));
  return c.json({ ok: true });
});

app.post("/api/w/:wsId/rotate-ingest-token", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const nextToken = randomToken(18);
  await c.env.DB.prepare(`UPDATE workspaces SET ingest_email_token = ? WHERE id = ?`)
    .bind(nextToken, wdb.workspaceId)
    .run();
  await wdb.logAudit({
    action: "workspace.ingest_token_rotated",
    resourceType: "workspace",
    resourceId: wdb.workspaceId,
    summary: "Rotated inbound CSV report email token",
  });
  const domain = c.env.INGEST_EMAIL_DOMAIN || "ingest.gabe.social";
  return c.json({ ingestEmail: `ingest+${nextToken}@${domain}` });
});

// ---------------------------------------------------------------------------
// 5. Team Member Invites & Per-Workspace RBAC Management
// ---------------------------------------------------------------------------
app.get("/api/w/:wsId/members", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const ws = await wdb.getWorkspace();

  const members = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.display_name, wm.role, wm.created_at
     FROM workspace_members wm
     JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id = ?
     ORDER BY wm.created_at ASC`,
  )
    .bind(wdb.workspaceId)
    .all<{ id: string; email: string; display_name: string; role: WorkspaceRole; created_at: string }>();

  const invites = await c.env.DB.prepare(
    `SELECT id, email, role, scope_type, scope_values_json, expires_at, created_at
     FROM team_invites
     WHERE org_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
     ORDER BY created_at DESC`,
  )
    .bind(ws.org_id, new Date().toISOString())
    .all<{
      id: string;
      email: string;
      role: WorkspaceRole;
      scope_type: string;
      scope_values_json: string;
      expires_at: string;
      created_at: string;
    }>();

  return c.json({
    members: members.results ?? [],
    pendingInvites: (invites.results ?? []).map((inv) => ({
      ...inv,
      scopeValues: JSON.parse(inv.scope_values_json || "[]"),
    })),
  });
});

app.post("/api/w/:wsId/invites", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const ws = await wdb.getWorkspace();

  const body = z
    .object({
      email: z.string().email(),
      role: z.enum(["admin", "editor", "viewer"]).default("editor"),
      scopeType: z.enum(["workspaces", "label", "all"]).default("workspaces"),
      scopeValues: z.array(z.string()).default([]),
    })
    .parse(await c.req.json());

  const scopeValues =
    body.scopeType === "workspaces" && body.scopeValues.length === 0
      ? [wdb.workspaceId]
      : body.scopeValues;

  const rawInviteToken = randomToken(28);
  const tokenHash = await sha256Hex(rawInviteToken);
  const inviteId = createId("inv");
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO team_invites (
      id, org_id, email, role, scope_type, scope_values_json, token_hash, invited_by, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      inviteId,
      ws.org_id,
      body.email.trim().toLowerCase(),
      body.role,
      body.scopeType,
      JSON.stringify(scopeValues),
      tokenHash,
      user.id,
      expiresAt,
    )
    .run();

  await wdb.logAudit({
    action: "team.invite_created",
    resourceType: "team_invite",
    resourceId: inviteId,
    summary: `Invited ${body.email.trim().toLowerCase()} as ${body.role} (${body.scopeType})`,
    payload: { email: body.email.trim().toLowerCase(), role: body.role, scopeType: body.scopeType },
  });

  const inviteUrl = `${getBaseUrl(c)}/invite/${rawInviteToken}`;
  const org = await c.env.DB.prepare(`SELECT name FROM organizations WHERE id = ?`)
    .bind(ws.org_id)
    .first<{ name: string }>();
  // The link stays in the response so the inviter can copy it when mail is unavailable.
  const mail = await sendMail(
    c.env,
    inviteEmail(body.email.trim().toLowerCase(), {
      inviterName: user.displayName,
      orgName: org?.name || ws.name,
      role: body.role,
      inviteUrl,
    }),
  );
  return c.json({ inviteId, inviteUrl, expiresAt, emailSent: mail.sent }, 201);
});

app.get("/api/invites/:token", async (c) => {
  const tokenHash = await sha256Hex(c.req.param("token"));
  const inv = await c.env.DB.prepare(
    `SELECT ti.id, ti.email, ti.role, ti.scope_type, ti.expires_at, o.name AS org_name
     FROM team_invites ti
     JOIN organizations o ON o.id = ti.org_id
     WHERE ti.token_hash = ? AND ti.accepted_at IS NULL AND ti.revoked_at IS NULL AND ti.expires_at > ?`,
  )
    .bind(tokenHash, new Date().toISOString())
    .first<{
      id: string;
      email: string;
      role: string;
      scope_type: string;
      expires_at: string;
      org_name: string;
    }>();

  if (!inv) return c.json({ error: "Invite link is invalid or expired" }, 404);
  return c.json({ invite: inv });
});

app.post("/api/invites/:token/accept", async (c) => {
  const user = await requireUser(c);
  const workspaceId = await acceptInviteForUser(c.env.DB, c.req.param("token"), user.id, user.email);
  return c.json({ ok: true, workspaceId });
});

app.delete("/api/w/:wsId/invites/:inviteId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const ws = await wdb.getWorkspace();
  await c.env.DB.prepare(`UPDATE team_invites SET revoked_at = ? WHERE id = ? AND org_id = ?`)
    .bind(new Date().toISOString(), c.req.param("inviteId"), ws.org_id)
    .run();
  return c.json({ ok: true });
});

app.delete("/api/w/:wsId/members/:targetUserId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const targetUserId = c.req.param("targetUserId");

  const target = await c.env.DB.prepare(
    `SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?`,
  )
    .bind(wdb.workspaceId, targetUserId)
    .first<{ role: WorkspaceRole }>();

  if (!target) throw new NotFoundError("Member not found");
  if (target.role === "owner") {
    throw new AccessDeniedError("Cannot remove workspace owner");
  }

  await c.env.DB.prepare(`DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?`)
    .bind(wdb.workspaceId, targetUserId)
    .run();

  // Strip revoked workspace from any active MCP OAuth tokens held by that user.
  const userMcpTokens = await c.env.DB.prepare(
    `SELECT id, allowed_workspace_ids_json FROM mcp_oauth_tokens WHERE user_id = ? AND revoked_at IS NULL`,
  )
    .bind(targetUserId)
    .all<{ id: string; allowed_workspace_ids_json: string }>();

  for (const tok of userMcpTokens.results ?? []) {
    const ids = (JSON.parse(tok.allowed_workspace_ids_json || "[]") as string[]).filter(
      (id) => id !== wdb.workspaceId,
    );
    await c.env.DB.prepare(`UPDATE mcp_oauth_tokens SET allowed_workspace_ids_json = ? WHERE id = ?`)
      .bind(JSON.stringify(ids), tok.id)
      .run();
  }

  // Notify the per-workspace Durable Object to terminate active agent WebSockets immediately.
  if (c.env.WORKSPACE_AGENT) {
    const stub = c.env.WORKSPACE_AGENT.get(c.env.WORKSPACE_AGENT.idFromName(wdb.workspaceId));
    await stub.fetch("https://do/revoke-user", {
      method: "POST",
      body: JSON.stringify({ userId: targetUserId }),
    });
  }

  await wdb.logAudit({
    action: "team.member_revoked",
    resourceType: "workspace_member",
    resourceId: targetUserId,
    summary: `Revoked workspace access, MCP scopes, and agent sessions for user ${targetUserId}`,
  });

  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 6. Connections, 1-Click Platform OAuth, Token Vault, Sync & CSV Ingestion
// ---------------------------------------------------------------------------
app.get("/api/oauth/:provider/callback", handlePlatformOAuthCallback);

app.get("/api/w/:wsId/oauth/providers", async (c) => {
  await openWorkspaceForUser(c, c.req.param("wsId"));
  return c.json({ providers: getOAuthProvidersStatus(c.env, getBaseUrl(c)) });
});

app.post("/api/w/:wsId/oauth/:provider/start", handlePlatformOAuthStart);
app.get("/api/w/:wsId/oauth/pending/:pendingId", handleGetPendingOAuthSelection);
app.post("/api/w/:wsId/oauth/pending/:pendingId/confirm", handleConfirmPendingOAuthSelection);

app.get("/api/w/:wsId/connections", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const rows = await wdb.all<{
    id: string;
    channel: string;
    auth_mode: string;
    status: string;
    account_id: string;
    account_name: string;
    last_synced_at: string | null;
    last_error: string | null;
    created_at: string;
    brand_id: string | null;
    brand_name: string | null;
    metadata_json: string | null;
  }>(
    `SELECT cn.id, cn.channel, cn.auth_mode, cn.status, cn.account_id, cn.account_name, cn.last_synced_at,
            cn.last_error, cn.created_at, cn.brand_id, b.name AS brand_name, cn.metadata_json
     FROM connections cn LEFT JOIN brands b ON b.id = cn.brand_id AND b.workspace_id = cn.workspace_id
     WHERE cn.workspace_id = ? ORDER BY cn.created_at DESC`,
  );
  const runByConn = await loadLatestSyncRuns(wdb);
  return c.json({
    connections: rows.map(({ brand_id, brand_name, metadata_json, ...r }) => ({
      ...r,
      brandId: brand_name ? brand_id : null,
      brandName: brand_name,
      parentName: parentNameOf(metadata_json),
      liveSync: hasLiveSync(r.channel as ChannelId),
      latestSync: runByConn.get(r.id) ?? null,
    })),
    catalog: CONNECTOR_CATALOG.map((entry) => ({ ...entry, liveSync: hasLiveSync(entry.id) })),
  });
});

// ---------------------------------------------------------------------------
// Brands: group a workspace's connections by business, and spin a brand out into its own workspace.
// ---------------------------------------------------------------------------
const BrandColorSchema = z.enum(BRAND_COLORS);

app.get("/api/w/:wsId/brands", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  return c.json(await listBrands(wdb));
});

app.post("/api/w/:wsId/brands", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const body = z.object({ name: z.string().trim().min(1).max(80), color: BrandColorSchema.optional() }).parse(await c.req.json());
  const brand = await createBrand(wdb, body.name, body.color);
  await wdb.logAudit({ action: "brand.created", resourceType: "brand", resourceId: brand.id, summary: `Created brand ${brand.name}` });
  return c.json({ brand }, 201);
});

app.get("/api/w/:wsId/brands/suggestions", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  return c.json({ suggestions: await brandSuggestionsFor(wdb) });
});

app.post("/api/w/:wsId/brands/suggestions/apply", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const body = z
    .object({
      groups: z
        .array(
          z.object({
            name: z.string().trim().min(1).max(80),
            connectionIds: z.array(z.string()).min(1).max(500),
            brandId: z.string().nullish(),
          }),
        )
        .min(1)
        .max(200),
    })
    .parse(await c.req.json());
  const brands = await applyBrandSuggestions(wdb, body.groups);
  await wdb.logAudit({
    action: "brand.suggestions_applied",
    resourceType: "brand",
    resourceId: brands.map((b) => b.id).join(",").slice(0, 200) || "none",
    summary: `Grouped accounts into ${brands.length} brand${brands.length === 1 ? "" : "s"}`,
    payload: { groups: body.groups.map((g) => ({ name: g.name, count: g.connectionIds.length })) },
  });
  return c.json({ brands });
});

app.post("/api/w/:wsId/brands/assign", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const body = z
    .object({ connectionIds: z.array(z.string()).min(1).max(500), brandId: z.string().nullable() })
    .parse(await c.req.json());
  await assignBrand(wdb, body.connectionIds, body.brandId);
  await wdb.logAudit({
    action: "brand.assigned",
    resourceType: "brand",
    resourceId: body.brandId ?? "unassigned",
    summary: `${body.brandId ? "Assigned" : "Unassigned"} ${body.connectionIds.length} account${body.connectionIds.length === 1 ? "" : "s"}`,
    payload: { connectionIds: body.connectionIds },
  });
  return c.json({ ok: true });
});

app.patch("/api/w/:wsId/brands/:brandId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const body = z
    .object({ name: z.string().trim().min(1).max(80).optional(), color: BrandColorSchema.optional() })
    .parse(await c.req.json());
  const brand = await updateBrand(wdb, c.req.param("brandId"), body);
  await wdb.logAudit({ action: "brand.updated", resourceType: "brand", resourceId: brand.id, summary: `Updated brand ${brand.name}` });
  return c.json({ brand });
});

app.delete("/api/w/:wsId/brands/:brandId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  await deleteBrand(wdb, c.req.param("brandId"));
  await wdb.logAudit({
    action: "brand.deleted",
    resourceType: "brand",
    resourceId: c.req.param("brandId"),
    summary: "Deleted brand; its accounts are now unassigned",
  });
  return c.json({ ok: true });
});

app.post("/api/w/:wsId/brands/:brandId/workspace", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const body = z
    .object({ name: z.string().trim().min(2).max(80).optional(), mode: z.enum(["copy", "move"]).default("copy") })
    .parse(await c.req.json().catch(() => ({})));
  const vault = getVault(c.env);
  const result = await createWorkspaceFromBrand({
    env: c.env,
    vault,
    source: wdb,
    brandId: c.req.param("brandId"),
    request: body,
    createWorkspace: (p) =>
      createWorkspaceRecord({
        db: c.env.DB,
        vault,
        orgId: p.orgId,
        ownerUserId: user.id,
        name: p.name,
        labels: p.labels as WorkspaceLabel[],
        currency: p.currency,
        timezone: p.timezone,
        monthlyBudgetTarget: p.monthlyBudgetTarget,
        targetCpa: p.targetCpa,
        targetRoas: p.targetRoas,
      }),
    waitUntil: (p) => c.executionCtx.waitUntil(p),
  });
  return c.json(result, 201);
});

app.post("/api/w/:wsId/connections", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");

  const body = z
    .object({
      channel: z.string().min(2),
      authMode: z.enum(["oauth", "system_user", "mcp_pkce", "byo_token", "csv_email", "windsor"]),
      accountId: z.string().min(1).max(120),
      accountName: z.string().min(1).max(120),
      readToken: z.string().optional(),
      writeToken: z.string().optional(),
    })
    .parse(await c.req.json());

  if (!getConnectorMeta(body.channel)) {
    return c.json({ error: `Unsupported channel: ${body.channel}` }, 400);
  }

  const ws = await wdb.getWorkspace();
  const vault = getVault(c.env);

  const encryptedRead = body.readToken
    ? await vault.encryptForWorkspace(
        ws.id,
        ws.wrapped_dek,
        ws.kek_version,
        JSON.stringify({ accessToken: body.readToken }),
        `conn:${body.channel}:read`,
      )
    : null;

  const encryptedWrite = body.writeToken
    ? await vault.encryptForWorkspace(
        ws.id,
        ws.wrapped_dek,
        ws.kek_version,
        JSON.stringify({ accessToken: body.writeToken }),
        `conn:${body.channel}:write`,
      )
    : null;

  const id = await saveConnection(wdb, {
    channel: body.channel,
    authMode: body.authMode,
    accountId: body.accountId,
    accountName: body.accountName,
    encryptedRead,
    encryptedWrite,
    metadata: { hasWriteToken: Boolean(encryptedWrite) },
  });

  await wdb.logAudit({
    action: "connection.added",
    resourceType: "connection",
    resourceId: id,
    summary: `Connected ${body.channel} (${body.accountName}) via ${body.authMode}`,
    payload: { channel: body.channel, accountId: body.accountId, authMode: body.authMode },
  });

  return c.json({ id, status: "connected" }, 201);
});

app.delete("/api/w/:wsId/connections/:connId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  await wdb.deleteById("connections", c.req.param("connId"));
  await wdb.logAudit({
    action: "connection.removed",
    resourceType: "connection",
    resourceId: c.req.param("connId"),
    summary: "Removed channel connection and encrypted credentials",
  });
  return c.json({ ok: true });
});

app.post("/api/w/:wsId/connections/:connId/sync", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const body = z
    .object({
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      days: z.number().int().min(1).max(365).optional(),
    })
    .parse(await c.req.json().catch(() => ({})));
  const endDate = body.endDate || new Date().toISOString().slice(0, 10);
  const startDate = body.startDate || isoDaysAgo((body.days ?? 30) - 1);
  if (startDate > endDate) return c.json({ error: "startDate must be on or before endDate" }, 400);
  const spanDays = (Date.parse(endDate) - Date.parse(startDate)) / 86_400_000;
  if (spanDays > 400) return c.json({ error: "Sync window is limited to 400 days per run" }, 400);

  const conn = await wdb.first<{ id: string; channel: ChannelId }>(
    `SELECT id, channel FROM connections WHERE workspace_id = ? AND id = ?`,
    c.req.param("connId"),
  );
  if (!conn) throw new NotFoundError("Connection not found");
  if (!hasLiveSync(conn.channel)) {
    return c.json(
      { error: `${conn.channel} has no live API sync yet. Upload a CSV or forward reports to your drop address.` },
      400,
    );
  }

  const run = await startConnectionSync({
    env: c.env,
    workspaceId: wdb.workspaceId,
    connectionId: conn.id,
    trigger: "manual",
    startDate,
    endDate,
    waitUntil: (p) => c.executionCtx.waitUntil(p),
  });
  return c.json({ syncRunId: run.syncRunId, mode: run.mode, startDate, endDate }, 202);
});

app.get("/api/w/:wsId/connections/:connId/sync-runs", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const runs = await wdb.all(
    `SELECT id, trigger, status, start_date, end_date, rows_upserted, error, created_at, finished_at
     FROM sync_runs WHERE workspace_id = ? AND connection_id = ? ORDER BY created_at DESC LIMIT 20`,
    c.req.param("connId"),
  );
  return c.json({ runs });
});

// Starts one durable sync per connection (all live-sync connections, or the ones listed)
// and returns immediately. Poll GET /sync-status for progress.
app.post("/api/w/:wsId/sync-all", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const body = z
    .object({
      days: z.number().int().min(1).max(365).optional(),
      connectionIds: z.array(z.string()).max(200).optional(),
    })
    .parse(await c.req.json().catch(() => ({})));
  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = isoDaysAgo((body.days ?? 365) - 1);

  const conns = await wdb.all<{ id: string; channel: ChannelId; status: string; has_creds: number }>(
    `SELECT id, channel, status, encrypted_read_credentials IS NOT NULL AS has_creds
     FROM connections WHERE workspace_id = ?`,
  );
  const wanted = body.connectionIds?.length ? new Set(body.connectionIds) : null;
  const targets = conns.filter(
    (cn) => (!wanted || wanted.has(cn.id)) && hasLiveSync(cn.channel) && cn.has_creds && cn.status !== "needs_reauth",
  );
  const skipped = conns
    .filter((cn) => (!wanted || wanted.has(cn.id)) && !targets.includes(cn))
    .map((cn) => ({
      connectionId: cn.id,
      reason: !hasLiveSync(cn.channel)
        ? "CSV only"
        : cn.status === "needs_reauth"
          ? "Needs reconnect"
          : "No stored credentials",
    }));

  const started: Array<{ connectionId: string; syncRunId: string; reused: boolean }> = [];
  for (const cn of targets) {
    const run = await startConnectionSync({
      env: c.env,
      workspaceId: wdb.workspaceId,
      connectionId: cn.id,
      trigger: body.days && body.days > 30 ? "backfill" : "manual",
      startDate,
      endDate,
      waitUntil: (p) => c.executionCtx.waitUntil(p),
    });
    started.push({ connectionId: cn.id, syncRunId: run.syncRunId, reused: run.mode === "existing" });
  }
  return c.json({ startDate, endDate, started, skipped }, 202);
});

// Latest sync run per connection, for progress polling.
app.get("/api/w/:wsId/sync-status", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const runs = [...(await loadLatestSyncRuns(wdb)).values()];
  const active = runs.filter((r) => r.status === "queued" || r.status === "running").length;
  return c.json({ active, runs });
});

app.post("/api/w/:wsId/ingest/csv", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const form = await c.req.formData();
  const file = form.get("file");
  const channel = String(form.get("channel") || "csv_email") as ChannelId;
  const sourceType = String(form.get("sourceType") || "revenue") as "paid" | "organic" | "web" | "revenue";

  if (!(file instanceof File)) {
    return c.json({ error: "CSV file field is required" }, 400);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await ingestCsvPayload({
    wdb,
    storage: c.env.STORAGE,
    filename: file.name,
    bytes,
    channel,
    sourceType,
  });
  return c.json({ result }, 201);
});

// Direct image/video creative asset upload into private workspace R2 storage.
app.post("/api/w/:wsId/creatives/upload", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");

  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return c.json({ error: "Creative image or video file is required" }, 400);
  }
  if (file.size > 25 * 1024 * 1024) {
    return c.json({ error: "Creative asset exceeds 25 MB limit" }, 400);
  }

  const contentType = file.type || "application/octet-stream";
  const isVideo = contentType.startsWith("video/") || /\.(mp4|webm|mov)$/i.test(file.name);
  const isImage = contentType.startsWith("image/") || /\.(jpg|jpeg|png|webp|gif)$/i.test(file.name);
  if (!isVideo && !isImage) {
    return c.json({ error: "Only JPG, PNG, WebP, GIF, MP4, WebM, and MOV files are supported" }, 400);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const phash = Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const ext = (file.name.split(".").pop() || (isVideo ? "mp4" : "jpg"))
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const creativeId = createId("crt");
  const r2Key = wdb.buildR2Key("creatives", `${creativeId}_${phash}.${ext}`);

  await c.env.STORAGE.put(r2Key, bytes, {
    httpMetadata: { contentType: isVideo ? contentType || "video/mp4" : contentType || "image/jpeg" },
    customMetadata: { workspaceId: wdb.workspaceId, phash, mediaType: isVideo ? "video" : "image" },
  });

  const title = String(form.get("title") || file.name.replace(/\.[^.]+$/, "")).trim().slice(0, 120);
  const caption = String(form.get("caption") || "").trim() || null;
  const channel = String(form.get("channel") || "meta_ads");
  const sourceType = form.get("sourceType") === "organic" ? "organic" : "paid";
  const aspectRatio = String(form.get("aspectRatio") || (isVideo ? "9:16" : "16:9"));

  await wdb.insert("creative_assets", {
    id: creativeId,
    channel,
    source_type: sourceType,
    external_id: `upload_${creativeId}`,
    phash,
    media_type: isVideo ? "video" : "image",
    title,
    caption,
    r2_thumb_key: isImage ? r2Key : null,
    r2_media_key: r2Key,
    aspect_ratio: aspectRatio,
  });

  await wdb.logAudit({
    action: "creative.uploaded",
    resourceType: "creative_asset",
    resourceId: creativeId,
    summary: `Uploaded ${isVideo ? "video" : "image"} creative "${title}" (${Math.round(file.size / 1024)} KB) to private R2`,
    payload: { r2Key, phash, channel, sourceType },
  });

  return c.json(
    {
      creativeId,
      mediaType: isVideo ? "video" : "image",
      r2MediaKey: r2Key,
      r2ThumbKey: isImage ? r2Key : null,
      phash,
      // Meta launches take JPG or PNG images uploaded here (spec creatives[].imageR2Key).
      metaLaunchEligible: isImage && /^(jpe?g|png)$/.test(ext),
    },
    201,
  );
});

// Private R2 media proxy strictly verifying workspace ownership + supporting HTTP Range video streaming.
// Playable media for one creative, fetched from the platform on demand (temporary links).
app.get("/api/w/:wsId/creatives/:creativeId/media", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const media = await resolveCreativeMedia({
    wdb,
    vault: getVault(c.env),
    env: c.env,
    creativeId: c.req.param("creativeId"),
  });
  c.header("Cache-Control", "private, max-age=300");
  return c.json(media);
});

app.get("/api/w/:wsId/media/:key{.*}", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const key = decodeURIComponent(c.req.param("key"));
  wdb.assertOwnsR2Key(key);

  const rangeHeader = c.req.header("range");
  if (rangeHeader) {
    const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
    if (match) {
      const start = Number(match[1]);
      const head = await c.env.STORAGE.head(key);
      if (!head) throw new NotFoundError("Media object not found");
      const end = match[2] ? Math.min(Number(match[2]), head.size - 1) : head.size - 1;
      const length = end - start + 1;
      const obj = await c.env.STORAGE.get(key, { range: { offset: start, length } });
      if (!obj) throw new NotFoundError("Media object not found");
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      headers.set("Accept-Ranges", "bytes");
      headers.set("Content-Range", `bytes ${start}-${end}/${head.size}`);
      headers.set("Content-Length", String(length));
      headers.set("Cache-Control", "private, max-age=3600");
      return new Response(obj.body, { status: 206, headers });
    }
  }

  const obj = await c.env.STORAGE.get(key);
  if (!obj) throw new NotFoundError("Media object not found");
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Length", String(obj.size));
  headers.set("Cache-Control", "private, max-age=3600");
  return new Response(obj.body, { headers });
});

// ---------------------------------------------------------------------------
// 7. Semantic Analytics, Creatives, Vision Tagging, Audiences & Daily Habits
// ---------------------------------------------------------------------------
function resolveDateWindow(c: { req: { query: (k: string) => string | undefined } }) {
  const endDate = c.req.query("endDate") || new Date().toISOString().slice(0, 10);
  const rawDays = c.req.query("days") || "30";
  if (rawDays === "ytd") {
    const startDate = `${endDate.slice(0, 4)}-01-01`;
    const diffDays = Math.max(
      1,
      Math.round((new Date(`${endDate}T00:00:00Z`).getTime() - new Date(`${startDate}T00:00:00Z`).getTime()) / 86_400_000) + 1,
    );
    return { startDate, endDate, days: diffDays };
  }
  const days = Math.min(365, Math.max(1, Number(rawDays) || 30));
  const startDate =
    c.req.query("startDate") ||
    new Date(new Date(`${endDate}T00:00:00Z`).getTime() - (days - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);
  return { startDate, endDate, days };
}

// ---------------------------------------------------------------------------
// Report: everything the Overview dashboard shows for the selected accounts/campaigns.
// ---------------------------------------------------------------------------
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const csvList = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 500),
  );
const ReportQuerySchema = z
  .object({
    startDate: isoDate.optional(),
    endDate: isoDate.optional(),
    compare: z.enum(["previous", "none"]).default("previous"),
    accountIds: csvList,
    campaignIds: csvList,
    channels: csvList,
    brandIds: csvList,
  })
  .transform((q) => {
    const endDate = q.endDate ?? new Date().toISOString().slice(0, 10);
    const startDate = q.startDate ?? isoDaysAgo(29, new Date(`${endDate}T00:00:00Z`));
    return { ...q, startDate, endDate };
  })
  .refine((q) => q.startDate <= q.endDate, { message: "startDate must be on or before endDate" })
  .refine((q) => daysInclusive(q.startDate, q.endDate) <= 400, { message: "Date range is limited to 400 days" });

function parseReportQuery(c: { req: { query: (k: string) => string | undefined } }) {
  return ReportQuerySchema.parse({
    startDate: c.req.query("startDate"),
    endDate: c.req.query("endDate"),
    compare: c.req.query("compare"),
    accountIds: c.req.query("accountIds"),
    campaignIds: c.req.query("campaignIds"),
    channels: c.req.query("channels"),
    brandIds: c.req.query("brandIds"),
  });
}

app.get("/api/w/:wsId/report", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("viewer");
  const q = parseReportQuery(c);
  const report = await buildReport(wdb, q, {
    loadLatestSyncRuns,
    hasLiveSync: (ch) => hasLiveSync(ch as ChannelId),
  });
  return c.json(report);
});

app.get("/api/w/:wsId/report/campaigns/:campaignId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("viewer");
  const q = parseReportQuery(c);
  const detail = await buildCampaignDetail(wdb, c.req.param("campaignId"), q);
  if (!detail) throw new NotFoundError("Campaign not found");
  return c.json(detail);
});

app.get("/api/w/:wsId/overview", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const { startDate, endDate } = resolveDateWindow(c);
  const rawAccountIds = c.req.query("accountIds") || c.req.query("accountId") || "";
  const accountIds = rawAccountIds
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const accountFilter = accountIds.length > 0 ? { accountIds } : {};

  const [connections, byAccount, byDate, byChannel, byCampaign, topCreatives, fatigued] = await Promise.all([
    wdb.all<{
      id: string;
      channel: string;
      account_id: string;
      account_name: string;
      status: string;
      last_synced_at: string | null;
      last_error: string | null;
    }>(
      `SELECT id, channel, account_id, account_name, status, last_synced_at, last_error
       FROM connections WHERE workspace_id = ? ORDER BY created_at ASC`,
    ),
    querySemanticMetrics(wdb, { startDate, endDate, groupBy: "account", limit: 50 }),
    querySemanticMetrics(wdb, { startDate, endDate, groupBy: "date", limit: 366, ...accountFilter }),
    querySemanticMetrics(wdb, { startDate, endDate, groupBy: "channel", limit: 20, ...accountFilter }),
    querySemanticMetrics(wdb, { startDate, endDate, groupBy: "campaign", limit: 50, ...accountFilter }),
    getTopCreatives(wdb, { startDate, endDate, sourceType: "all", sortBy: "spend", limit: 12 }),
    detectThreeDayFatigue(wdb, endDate),
  ]);

  const metricsByAccount = new Map(byAccount.rows.map((r) => [r.key, r]));
  const runByConn = await loadLatestSyncRuns(wdb);
  const accounts = connections.map((conn) => {
    const agg = metricsByAccount.get(conn.account_id);
    const run = runByConn.get(conn.id);
    return {
      connectionId: conn.id,
      liveSync: hasLiveSync(conn.channel as ChannelId),
      syncStatus: run?.status ?? null,
      syncProgress: run?.progress ?? null,
      channel: conn.channel,
      accountId: conn.account_id,
      accountName: conn.account_name,
      status: conn.status,
      lastSyncedAt: conn.last_synced_at,
      lastError: conn.last_error,
      currency: agg?.currency || byDate.currency,
      metrics: agg?.metrics || {
        spend: 0,
        impressions: 0,
        reach: 0,
        clicks: 0,
        conversions: 0,
        revenue: 0,
        sessions: 0,
        roas: 0,
        cpa: 0,
        ctr: 0,
      },
    };
  });

  const pendingApprovals = await wdb.first<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM campaign_plans WHERE workspace_id = ? AND status = 'pending_approval'`,
  );

  return c.json({
    dateRange: { startDate, endDate },
    currency: byDate.currency,
    attributionWindow: byDate.attributionWindow,
    selectedAccountIds: accountIds,
    accounts,
    totals: byDate.totals,
    trend: byDate.rows,
    byChannel: byChannel.rows,
    byCampaign: byCampaign.rows,
    boostCandidates: topCreatives.filter((item) => item.boostCandidate).slice(0, 5),
    fatigueWatch: fatigued,
    pendingApprovalCount: Number(pendingApprovals?.cnt || 0),
  });
});

app.post("/api/w/:wsId/query", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const body = await c.req.json();
  const data = await querySemanticMetrics(wdb, body);
  return c.json(data);
});

app.get("/api/w/:wsId/creatives", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const { startDate, endDate } = resolveDateWindow(c);
  const creatives = await getTopCreatives(wdb, {
    startDate,
    endDate,
    sourceType: (c.req.query("sourceType") as "all" | "paid" | "organic") || "all",
    channel: c.req.query("channel") || undefined,
    tagFilter: c.req.query("tag") || undefined,
    sortBy:
      (c.req.query("sortBy") as "spend" | "roas" | "cpa" | "hookRate" | "ctr" | "organicEngagementRate") ||
      "spend",
  });
  return c.json({ creatives, dateRange: { startDate, endDate } });
});

app.post("/api/w/:wsId/creatives/:creativeId/tag", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const creativeId = c.req.param("creativeId");
  const asset = await wdb.first<{
    id: string;
    title: string;
    caption: string | null;
    media_type: string;
    duration_sec: number | null;
  }>(`SELECT id, title, caption, media_type, duration_sec FROM creative_assets WHERE workspace_id = ? AND id = ?`, creativeId);

  if (!asset) throw new NotFoundError("Creative not found");

  // Load workspace BYOK Gemini key if configured; else fall back to env or deterministic tagger.
  let geminiKey = c.env.DEFAULT_GEMINI_API_KEY;
  const byok = await wdb.first<{ encrypted_api_key: string }>(
    `SELECT encrypted_api_key FROM byok_keys WHERE workspace_id = ? AND provider = 'gemini'`,
  );
  if (byok) {
    const ws = await wdb.getWorkspace();
    geminiKey = await getVault(c.env).decryptForWorkspace(
      ws.id,
      ws.wrapped_dek,
      ws.kek_version,
      byok.encrypted_api_key,
      "byok:gemini",
    );
  }

  const tags = await tagCreativeAsset({
    title: asset.title,
    caption: asset.caption,
    mediaType: asset.media_type,
    durationSec: asset.duration_sec,
    geminiApiKey: geminiKey,
    aiGatewayUrl: c.env.CLOUDFLARE_AI_GATEWAY_URL,
  });

  await wdb.updateById("creative_assets", creativeId, { ai_tags_json: JSON.stringify(tags) });
  return c.json({ creativeId, tags });
});

app.get("/api/w/:wsId/audiences", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const { startDate, endDate } = resolveDateWindow(c);
  const dimensionType =
    (c.req.query("dimension") as "placement" | "geo" | "age_gender" | "targeting" | "landing_page") ||
    "placement";
  const rows = await getAudienceBreakdowns(wdb, {
    startDate,
    endDate,
    dimensionType,
    channel: c.req.query("channel") || undefined,
  });
  return c.json({ dimensionType, dateRange: { startDate, endDate }, rows });
});

app.get("/api/w/:wsId/explain-change", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const { startDate, endDate, days } = resolveDateWindow(c);
  const prevEnd = new Date(new Date(`${startDate}T00:00:00Z`).getTime() - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const prevStart = new Date(new Date(`${prevEnd}T00:00:00Z`).getTime() - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const report = await explainMetricChange(wdb, {
    currentStart: startDate,
    currentEnd: endDate,
    previousStart: prevStart,
    previousEnd: prevEnd,
    channel: c.req.query("channel") || undefined,
  });
  return c.json(report);
});

// ---------------------------------------------------------------------------
// 8. Dynamic Dashboards & Strictly Pinned Client Share Links
// ---------------------------------------------------------------------------
app.get("/api/w/:wsId/dashboards", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const rows = await wdb.all<{
    id: string;
    title: string;
    description: string | null;
    prompt_source: string | null;
    spec_json: string;
    pinned: number;
    share_token_hash: string | null;
    share_expires_at: string | null;
    created_at: string;
  }>(`SELECT * FROM dashboards WHERE workspace_id = ? ORDER BY pinned DESC, created_at DESC`);
  return c.json({
    dashboards: rows.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      promptSource: r.prompt_source,
      spec: JSON.parse(r.spec_json),
      pinned: r.pinned === 1,
      isShared: Boolean(r.share_token_hash),
      shareExpiresAt: r.share_expires_at,
      createdAt: r.created_at,
    })),
  });
});

app.post("/api/w/:wsId/dashboards/generate", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const body = z
    .object({
      prompt: z.string().min(3).max(500),
      title: z.string().min(2).max(120).optional(),
      pinned: z.boolean().optional(),
    })
    .parse(await c.req.json());

  const spec = DashboardSpecSchema.parse(composeDashboardFromPrompt(body.prompt));
  if (body.title) spec.title = body.title;

  // Auto-bind portfolio/account names mentioned in the prompt (e.g. "SCM", "HardMute")
  const conns = await wdb.all<{ account_id: string; account_name: string }>(
    `SELECT account_id, account_name FROM connections WHERE workspace_id = ?`,
  );
  const lowerPrompt = body.prompt.toLowerCase();
  const matchedIds = conns
    .filter((conn) => {
      const name = conn.account_name.trim().toLowerCase();
      return name.length >= 2 && lowerPrompt.includes(name);
    })
    .map((conn) => conn.account_id);
  if (matchedIds.length > 0) {
    spec.accountIds = matchedIds;
  }

  const id = createId("dsh");
  await wdb.insert("dashboards", {
    id,
    title: spec.title,
    description: spec.description ?? null,
    prompt_source: body.prompt,
    spec_json: JSON.stringify(spec),
    pinned: body.pinned ? 1 : 0,
    created_by: user.id,
  });

  await wdb.logAudit({
    action: "dashboard.generated",
    resourceType: "dashboard",
    resourceId: id,
    summary: `Built dynamic dashboard "${spec.title}"`,
  });

  return c.json({ id, spec }, 201);
});

app.post("/api/w/:wsId/dashboards/:dashId/share", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const body = z
    .object({
      expiresInDays: z.number().int().min(1).max(365).default(30),
      passcode: z.string().min(4).max(40).optional(),
    })
    .parse(await c.req.json().catch(() => ({})));

  const dashId = c.req.param("dashId");
  const rawToken = randomToken(28);
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + body.expiresInDays * 86_400_000).toISOString();
  const passcodeHash = body.passcode ? await hashPassword(body.passcode) : null;

  await wdb.updateById("dashboards", dashId, {
    share_token_hash: tokenHash,
    share_expires_at: expiresAt,
    share_passcode_hash: passcodeHash,
  });

  await wdb.logAudit({
    action: "dashboard.shared",
    resourceType: "dashboard",
    resourceId: dashId,
    summary: `Issued pinned read-only share link expiring ${expiresAt.slice(0, 10)}`,
  });

  return c.json({ shareUrl: `${getBaseUrl(c)}/share/${rawToken}`, expiresAt });
});

app.delete("/api/w/:wsId/dashboards/:dashId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  await wdb.deleteById("dashboards", c.req.param("dashId"));
  return c.json({ ok: true });
});

// Public read-only endpoint strictly pinned to ONE dashboard + ONE workspace.
app.get("/api/share/:shareToken", async (c) => {
  const tokenHash = await sha256Hex(c.req.param("shareToken"));
  const dash = await c.env.DB.prepare(
    `SELECT d.*, w.name AS workspace_name, w.currency
     FROM dashboards d
     JOIN workspaces w ON w.id = d.workspace_id
     WHERE d.share_token_hash = ? AND (d.share_expires_at IS NULL OR d.share_expires_at > ?)`,
  )
    .bind(tokenHash, new Date().toISOString())
    .first<{
      id: string;
      workspace_id: string;
      workspace_name: string;
      currency: string;
      title: string;
      description: string | null;
      spec_json: string;
      share_passcode_hash: string | null;
    }>();

  if (!dash) return c.json({ error: "Shared dashboard not found or expired" }, 404);

  if (dash.share_passcode_hash) {
    const provided = c.req.header("x-share-passcode") || "";
    if (!provided || !(await verifyPassword(provided, dash.share_passcode_hash))) {
      return c.json({ error: "Passcode required", passcodeRequired: true }, 401);
    }
  }

  const wdb = WorkspaceDB.openSystem(c.env.DB, dash.workspace_id, "share_link");
  const spec = DashboardSpecSchema.parse(JSON.parse(dash.spec_json));
  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - (spec.defaultDateRangeDays - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const [trend, byChannel, creatives] = await Promise.all([
    querySemanticMetrics(wdb, { startDate, endDate, groupBy: "date", limit: 90 }),
    querySemanticMetrics(wdb, { startDate, endDate, groupBy: "channel", limit: 20 }),
    getTopCreatives(wdb, { startDate, endDate, sourceType: "all", sortBy: "roas", limit: 8 }),
  ]);

  return c.json({
    dashboard: {
      id: dash.id,
      title: dash.title,
      description: dash.description,
      workspaceName: dash.workspace_name,
      currency: dash.currency,
      spec,
    },
    data: {
      dateRange: { startDate, endDate },
      totals: trend.totals,
      trend: trend.rows,
      byChannel: byChannel.rows,
      creatives,
    },
  });
});

// ---------------------------------------------------------------------------
// 9. Guardrails, Campaign Plans, 2-Step Approval Queue, Kill Switch & Audit Log
// ---------------------------------------------------------------------------
app.get("/api/w/:wsId/guardrails", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const policy = await wdb.getGuardrailPolicy();
  return c.json({ policy });
});

app.patch("/api/w/:wsId/guardrails", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const current = await wdb.getGuardrailPolicy();
  const body = z
    .object({
      maxDailyBudget: z.number().positive().optional(),
      maxBudgetChangePct: z.number().min(1).max(200).optional(),
      allowedAccountIds: z.array(z.string()).optional(),
      namingPattern: z.string().min(3).max(160).optional(),
      mandatoryUtmTemplate: z.string().min(3).max(300).optional(),
    })
    .parse(await c.req.json());

  await wdb.upsert("guardrail_policies", {
    max_daily_budget: body.maxDailyBudget ?? current.max_daily_budget,
    max_budget_change_pct: body.maxBudgetChangePct ?? current.max_budget_change_pct,
    allowed_account_ids_json: JSON.stringify(body.allowedAccountIds ?? current.allowed_account_ids),
    naming_pattern: body.namingPattern ?? current.naming_pattern,
    mandatory_utm_template: body.mandatoryUtmTemplate ?? current.mandatory_utm_template,
    kill_switch_active: current.kill_switch_active ? 1 : 0,
    updated_at: new Date().toISOString(),
  });

  await wdb.logAudit({
    action: "guardrails.updated",
    resourceType: "guardrail_policy",
    resourceId: wdb.workspaceId,
    summary: "Updated workspace spend ceilings and naming/UTM guardrails",
    payload: body,
    previousState: current,
  });

  return c.json({ policy: await wdb.getGuardrailPolicy() });
});

function launchDeps(c: Context<{ Bindings: EnvBindings }>, wdb: WorkspaceDB): LaunchDeps {
  return { wdb, vault: getVault(c.env, c.req.url), env: c.env, storage: c.env.STORAGE };
}

function launchErrorResponse(c: Context<{ Bindings: EnvBindings }>, err: unknown) {
  if (err instanceof LaunchError) {
    const status = (err.status === 409 ? 409 : err.status >= 500 ? 502 : 400) as 400 | 409 | 502;
    return c.json({ error: err.message, details: err.details }, status);
  }
  throw err;
}

// Engaging pauses every campaign Ads Talk launched, on the platform, one by one. The policy flag is
// set first so no approval or activation can start while the pauses run.
app.post("/api/w/:wsId/kill-switch", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const body = z.object({ active: z.boolean() }).parse(await c.req.json());
  const current = await wdb.getGuardrailPolicy();

  await wdb.upsert("guardrail_policies", {
    max_daily_budget: current.max_daily_budget,
    max_budget_change_pct: current.max_budget_change_pct,
    allowed_account_ids_json: JSON.stringify(current.allowed_account_ids),
    naming_pattern: current.naming_pattern,
    mandatory_utm_template: current.mandatory_utm_template,
    kill_switch_active: body.active ? 1 : 0,
    updated_at: new Date().toISOString(),
  });

  const results = body.active ? await pauseAllLaunchedCampaigns(launchDeps(c, wdb)) : [];
  const failed = results.filter((r) => !r.ok);

  await wdb.logAudit({
    action: body.active ? "guardrails.kill_switch_engaged" : "guardrails.kill_switch_released",
    resourceType: "guardrail_policy",
    resourceId: wdb.workspaceId,
    summary: body.active
      ? failed.length > 0
        ? `ENGAGED Workspace Kill Switch: paused ${results.length - failed.length} of ${results.length} Meta campaigns. FAILED to pause: ${failed.map((f) => f.campaignId).join(", ")}`
        : `ENGAGED Workspace Kill Switch: paused ${results.length} Meta campaigns and blocked approvals and activations`
      : "Released Workspace Kill Switch (no campaigns were reactivated)",
    payload: { results },
  });

  return c.json({
    killSwitchActive: body.active,
    ok: failed.length === 0,
    pausedCount: results.length - failed.length,
    results,
    failed,
  });
});

app.get("/api/w/:wsId/plans", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const rows = await wdb.all<{
    id: string;
    title: string;
    channel: string;
    account_id: string;
    status: string;
    spec_json: string;
    diff_json: string;
    guardrail_report_json: string;
    max_7d_spend_exposure: number;
    drafted_by_client: string;
    external_campaign_id: string | null;
    execution_json: string | null;
    last_platform_status: string | null;
    last_platform_error: string | null;
    last_platform_checked_at: string | null;
    created_at: string;
    updated_at: string;
    approved_at: string | null;
    activated_at: string | null;
  }>(`SELECT * FROM campaign_plans WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 60`);

  const staleBefore = Date.now() - STALE_LAUNCH_MS;
  return c.json({
    plans: rows.map((r) => {
      const execution = r.execution_json ? (JSON.parse(r.execution_json) as MetaExecutionRecord) : null;
      return {
        id: r.id,
        title: r.title,
        channel: r.channel,
        accountId: r.account_id,
        status: r.status,
        launchable: isLaunchableChannel(r.channel),
        launchBlockedReason: isLaunchableChannel(r.channel) ? null : draftOnlyMessage(r.channel),
        spec: JSON.parse(r.spec_json),
        diff: JSON.parse(r.diff_json),
        guardrails: JSON.parse(r.guardrail_report_json),
        max7dSpendExposure: r.max_7d_spend_exposure,
        draftedByClient: r.drafted_by_client,
        externalCampaignId: r.external_campaign_id,
        execution,
        adsManagerUrl:
          r.channel === "meta_ads" && r.external_campaign_id
            ? metaAdsManagerCampaignUrl(r.account_id, r.external_campaign_id)
            : null,
        platformStatus: r.last_platform_status,
        platformError: r.last_platform_error,
        platformCheckedAt: r.last_platform_checked_at,
        canRecover:
          (r.status === "launching" && new Date(r.updated_at).getTime() < staleBefore) ||
          (r.status === "launch_failed" && Boolean(r.external_campaign_id)),
        createdAt: r.created_at,
        approvedAt: r.approved_at,
        activatedAt: r.activated_at,
      };
    }),
  });
});

app.post("/api/w/:wsId/plans", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("editor");
  const spec = CampaignSpecSchema.parse(await c.req.json());
  for (const cr of spec.creatives) {
    if (cr.imageR2Key) wdb.assertOwnsR2Key(cr.imageR2Key);
  }
  const policy = await wdb.getGuardrailPolicy();
  const guardrails = evaluateGuardrails(spec, policy);
  const diff = buildApprovalDiff(spec);
  const id = createId("pln");
  const status = guardrails.passed ? "pending_approval" : "draft";

  await wdb.insert("campaign_plans", {
    id,
    title: spec.title,
    channel: spec.channel,
    account_id: spec.accountId,
    status,
    spec_json: JSON.stringify(spec),
    diff_json: JSON.stringify(diff),
    guardrail_report_json: JSON.stringify(guardrails),
    max_7d_spend_exposure: guardrails.max7dSpendExposure,
    drafted_by_user_id: user.id,
    drafted_by_client: "web",
  });

  await wdb.logAudit({
    action: "campaign_plan.created",
    resourceType: "campaign_plan",
    resourceId: id,
    summary: `Drafted ${spec.channel} campaign "${spec.title}" (${status})`,
    payload: { guardrails },
  });

  return c.json({ id, status, guardrails, diff }, 201);
});

// Step 1 of 2-step launch: human approval creates the campaign PAUSED on Meta (campaign, ad set,
// creatives, ads). Other channels are draft only and are refused here.
app.post("/api/w/:wsId/plans/:planId/approve", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  try {
    const result = await approvePlan({ deps: launchDeps(c, wdb), planId: c.req.param("planId"), userId: user.id });
    return c.json({
      ok: true,
      status: result.status,
      externalCampaignId: result.record.campaignId,
      execution: result.record,
      platformStatus: result.effectiveStatus,
    });
  } catch (err) {
    return launchErrorResponse(c, err);
  }
});

// Step 2 of 2-step launch: explicit second confirmation sets the Meta campaign ACTIVE.
app.post("/api/w/:wsId/plans/:planId/activate", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  try {
    const result = await activatePlan({ deps: launchDeps(c, wdb), planId: c.req.param("planId"), userId: user.id });
    return c.json({ ok: true, status: result.status, platformStatus: result.effectiveStatus });
  } catch (err) {
    return launchErrorResponse(c, err);
  }
});

app.post("/api/w/:wsId/plans/:planId/reject", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const planId = c.req.param("planId");
  // Only plans with nothing on the ad account can be rejected. A launched campaign must be paused instead.
  const rejected = await wdb.all<{ id: string }>(
    `UPDATE campaign_plans SET status = 'rejected', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE workspace_id = ? AND id = ? AND status IN ('draft', 'pending_approval', 'launch_failed') AND external_campaign_id IS NULL
     RETURNING id`,
    planId,
  );
  if (rejected.length !== 1) {
    return c.json({ error: "Only plans that have nothing on the ad account can be rejected. Pause a launched campaign instead." }, 409);
  }
  await wdb.logAudit({
    action: "campaign_plan.rejected",
    resourceType: "campaign_plan",
    resourceId: planId,
    summary: `Rejected campaign plan ${planId}`,
  });
  return c.json({ ok: true, status: "rejected" });
});

// Pauses the campaign on Meta. Kept at /rollback for existing clients; /pause is the same action.
const pauseHandler = async (c: Context<{ Bindings: EnvBindings }>) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId")!);
  try {
    const result = await pausePlan({ deps: launchDeps(c, wdb), planId: c.req.param("planId")! });
    return c.json({ ok: true, status: result.status, platformStatus: result.effectiveStatus });
  } catch (err) {
    return launchErrorResponse(c, err);
  }
};
app.post("/api/w/:wsId/plans/:planId/pause", pauseHandler);
app.post("/api/w/:wsId/plans/:planId/rollback", pauseHandler);

// Cleans up a launch that was interrupted or whose cleanup left objects on Meta.
app.post("/api/w/:wsId/plans/:planId/recover", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  try {
    const result = await recoverPlanLaunch({ deps: launchDeps(c, wdb), planId: c.req.param("planId") });
    return c.json({ ok: (result.cleanup?.failed.length ?? 0) === 0, status: result.status, cleanup: result.cleanup });
  } catch (err) {
    return launchErrorResponse(c, err);
  }
});

app.get("/api/w/:wsId/audit-logs", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const logs = await wdb.all(
    `SELECT id, actor_user_id, actor_client, action, resource_type, resource_id, summary, created_at
     FROM audit_logs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100`,
  );
  return c.json({ logs });
});

// ---------------------------------------------------------------------------
// 10. BYOK Keys, MCP Connections & In-App Workspace Copilot (Durable Object)
// ---------------------------------------------------------------------------
app.get("/api/w/:wsId/byok", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const keys = await wdb.all(
    `SELECT id, provider, label, key_hint, created_at FROM byok_keys WHERE workspace_id = ?`,
  );
  return c.json({ keys });
});

app.post("/api/w/:wsId/byok", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  const body = z
    .object({
      provider: z.enum(["anthropic", "openai", "gemini", "openrouter"]),
      label: z.string().min(1).max(60),
      apiKey: z.string().min(8).max(300),
    })
    .parse(await c.req.json());

  const ws = await wdb.getWorkspace();
  const encrypted = await getVault(c.env).encryptForWorkspace(
    ws.id,
    ws.wrapped_dek,
    ws.kek_version,
    body.apiKey.trim(),
    `byok:${body.provider}`,
  );
  const keyHint = `${body.apiKey.slice(0, 6)}...${body.apiKey.slice(-4)}`;

  await wdb.upsert("byok_keys", {
    id: createId("key"),
    provider: body.provider,
    label: body.label.trim(),
    encrypted_api_key: encrypted,
    key_hint: keyHint,
  });

  await wdb.logAudit({
    action: "byok.saved",
    resourceType: "byok_key",
    resourceId: body.provider,
    summary: `Saved encrypted ${body.provider} BYOK key (${keyHint})`,
  });

  return c.json({ ok: true, keyHint }, 201);
});

app.delete("/api/w/:wsId/byok/:keyId", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  wdb.requireRole("admin");
  await wdb.deleteById("byok_keys", c.req.param("keyId"));
  return c.json({ ok: true });
});

app.get("/api/mcp/tokens", async (c) => {
  const user = await requireUser(c);
  return c.json({ tokens: await listUserMcpGrants(c.env.DB, user.id) });
});

app.delete("/api/mcp/tokens/:tokenId", async (c) => {
  const user = await requireUser(c);
  const revoked = await revokeUserMcpGrant(c.env.DB, user.id, c.req.param("tokenId"));
  if (!revoked) throw new NotFoundError("Connection not found");
  return c.json({ ok: true });
});

app.get("/api/w/:wsId/copilot/messages", async (c) => {
  const { wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  if (!c.env.WORKSPACE_AGENT) return c.json({ messages: [] });
  const stub = c.env.WORKSPACE_AGENT.get(c.env.WORKSPACE_AGENT.idFromName(wdb.workspaceId));
  const res = await stub.fetch("https://do/messages");
  return c.json(await res.json());
});

app.post("/api/w/:wsId/copilot/messages", async (c) => {
  const { user, wdb } = await openWorkspaceForUser(c, c.req.param("wsId"));
  const body = z.object({ message: z.string().min(1).max(2000) }).parse(await c.req.json());

  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
  const overview = await querySemanticMetrics(wdb, { startDate, endDate, groupBy: "channel", limit: 15 });
  const fatigued = await detectThreeDayFatigue(wdb, endDate);
  const creatives = await getTopCreatives(wdb, { startDate, endDate, sourceType: "all", sortBy: "roas", limit: 5 });

  const lower = body.message.toLowerCase();
  let reply = "";
  let actionLink: string | undefined;

  if (lower.includes("dashboard") || lower.includes("chart") || lower.includes("build a view")) {
    const spec = composeDashboardFromPrompt(body.message);
    const id = createId("dsh");
    await wdb.insert("dashboards", {
      id,
      title: spec.title,
      description: spec.description ?? null,
      prompt_source: body.message,
      spec_json: JSON.stringify(spec),
      pinned: 0,
      created_by: user.id,
    });
    actionLink = `/w/${wdb.workspaceId}/dashboards?id=${id}`;
    reply = `Built and saved dynamic dashboard "${spec.title}" with ${spec.widgets.length} verified semantic widgets over ${startDate} to ${endDate}.`;
  } else if (lower.includes("fatigue") || lower.includes("tired")) {
    reply =
      fatigued.length > 0
        ? `Found ${fatigued.length} fatigued creatives over the last 3 days:\n` +
          fatigued.map((f) => `- ${f.title} (${f.channel}): ${f.reason}`).join("\n")
        : `No creatives triggered the 3-day fatigue watch (rising frequency + falling CTR) as of ${endDate}.`;
  } else {
    const t = overview.totals;
    const topC = creatives[0];
    reply =
      `Verified semantic snapshot (${startDate} to ${endDate}, ${overview.currency}):\n` +
      `- Total Spend: ${t.spend.toLocaleString()} | Attributed/Blended Revenue: ${t.revenue.toLocaleString()} | Blended MER: ${t.blendedMer}x\n` +
      `- Blended CPA: ${t.cpa} | Paid CTR: ${t.ctr}% | Organic Reach: ${t.reach.toLocaleString()}\n` +
      (topC
        ? `- Top Creative: "${topC.title}" (${topC.channel}, ROAS ${topC.metrics.roas}x, Hook Rate ${topC.metrics.hookRate}%)`
        : `- No creatives synced yet. Connect a channel or upload a CSV to populate creative rankings.`);
  }

  if (c.env.WORKSPACE_AGENT) {
    const stub = c.env.WORKSPACE_AGENT.get(c.env.WORKSPACE_AGENT.idFromName(wdb.workspaceId));
    await stub.fetch("https://do/messages", {
      method: "POST",
      body: JSON.stringify({ id: createId("msg"), userId: user.id, role: "user", content: body.message }),
    });
    await stub.fetch("https://do/messages", {
      method: "POST",
      body: JSON.stringify({
        id: createId("msg"),
        userId: user.id,
        role: "assistant",
        content: reply,
        metadata: actionLink ? { actionLink } : {},
      }),
    });
  }

  return c.json({ reply, actionLink });
});

// Fallback to Cloudflare Workers Static Assets (SPA)
app.all("*", async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.text("Not found", 404);
});

// ---------------------------------------------------------------------------
// Helpers: Workspace creation, listing, and Invite acceptance
// ---------------------------------------------------------------------------
async function createWorkspaceRecord(params: {
  db: D1Database;
  vault: ReturnType<typeof getVault>;
  orgId: string;
  ownerUserId: string;
  name: string;
  labels: WorkspaceLabel[];
  currency: string;
  timezone: string;
  monthlyBudgetTarget?: number;
  targetCpa?: number;
  targetRoas?: number;
}) {
  const id = createId("ws");
  const slugBase = params.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
  const slug = `${slugBase || "workspace"}-${id.slice(-5)}`;
  const ingestToken = randomToken(18);
  const { wrappedDek, kekVersion } = await params.vault.generateWrappedWorkspaceDek(id);

  await params.db
    .prepare(
      `INSERT INTO workspaces (
        id, org_id, name, slug, labels_json, currency, timezone, ingest_email_token,
        monthly_budget_target, target_cpa, target_roas, wrapped_dek, kek_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      params.orgId,
      params.name,
      slug,
      JSON.stringify(params.labels),
      params.currency,
      params.timezone,
      ingestToken,
      params.monthlyBudgetTarget ?? null,
      params.targetCpa ?? null,
      params.targetRoas ?? null,
      wrappedDek,
      kekVersion,
    )
    .run();

  await params.db
    .prepare(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')`)
    .bind(id, params.ownerUserId)
    .run();

  await params.db
    .prepare(`INSERT INTO guardrail_policies (workspace_id) VALUES (?)`)
    .bind(id)
    .run();

  return {
    id,
    orgId: params.orgId,
    name: params.name,
    slug,
    labels: params.labels,
    currency: params.currency,
    timezone: params.timezone,
    role: "owner" as WorkspaceRole,
  };
}

async function listUserWorkspaces(db: D1Database, userId: string) {
  const rows = await db
    .prepare(
      `SELECT w.id, w.org_id, w.name, w.slug, w.labels_json, w.currency, w.timezone,
              w.ingest_email_token, w.allowed_ingest_senders_json, w.monthly_budget_target,
              w.target_cpa, w.target_roas, w.target_mer, wm.role
       FROM workspace_members wm
       JOIN workspaces w ON w.id = wm.workspace_id
       WHERE wm.user_id = ?
       ORDER BY w.created_at ASC`,
    )
    .bind(userId)
    .all<{
      id: string;
      org_id: string;
      name: string;
      slug: string;
      labels_json: string;
      currency: string;
      timezone: string;
      ingest_email_token: string;
      allowed_ingest_senders_json: string;
      monthly_budget_target: number | null;
      target_cpa: number | null;
      target_roas: number | null;
      target_mer: number | null;
      role: WorkspaceRole;
    }>();

  return (rows.results ?? []).map((r) => ({
    id: r.id,
    orgId: r.org_id,
    name: r.name,
    slug: r.slug,
    labels: JSON.parse(r.labels_json || "[]") as WorkspaceLabel[],
    currency: r.currency,
    timezone: r.timezone,
    ingestEmailToken: r.ingest_email_token,
    allowedIngestSenders: JSON.parse(r.allowed_ingest_senders_json || "[]") as string[],
    monthlyBudgetTarget: r.monthly_budget_target,
    targetCpa: r.target_cpa,
    targetRoas: r.target_roas,
    targetMer: r.target_mer,
    role: r.role,
  }));
}

async function acceptInviteForUser(
  db: D1Database,
  rawToken: string,
  userId: string,
  userEmail: string,
): Promise<string> {
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date().toISOString();
  const inv = await db
    .prepare(
      `SELECT * FROM team_invites
       WHERE token_hash = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
    )
    .bind(tokenHash, now)
    .first<{
      id: string;
      org_id: string;
      email: string;
      role: WorkspaceRole;
      scope_type: "workspaces" | "label" | "all";
      scope_values_json: string;
      invited_by: string;
    }>();

  if (!inv) {
    throw new NotFoundError("Invite link is invalid or expired");
  }
  if (inv.email.toLowerCase() !== userEmail.toLowerCase()) {
    throw new AccessDeniedError("This invite was issued to a different email address");
  }

  const scopeValues = JSON.parse(inv.scope_values_json || "[]") as string[];
  const orgWorkspaces = await db
    .prepare(`SELECT id, labels_json FROM workspaces WHERE org_id = ?`)
    .bind(inv.org_id)
    .all<{ id: string; labels_json: string }>();

  const targetIds: string[] = [];
  for (const w of orgWorkspaces.results ?? []) {
    if (inv.scope_type === "all") {
      targetIds.push(w.id);
    } else if (inv.scope_type === "workspaces" && scopeValues.includes(w.id)) {
      targetIds.push(w.id);
    } else if (inv.scope_type === "label") {
      const labels = (JSON.parse(w.labels_json || "[]") as WorkspaceLabel[]).map((l) =>
        l.name.toLowerCase(),
      );
      if (scopeValues.some((v) => labels.includes(v.toLowerCase()))) {
        targetIds.push(w.id);
      }
    }
  }

  for (const wsId of targetIds) {
    await db
      .prepare(
        `INSERT OR REPLACE INTO workspace_members (workspace_id, user_id, role, invited_by)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(wsId, userId, inv.role, inv.invited_by)
      .run();
  }

  await db.prepare(`UPDATE team_invites SET accepted_at = ? WHERE id = ?`).bind(now, inv.id).run();
  if (!targetIds[0]) throw new NotFoundError("No matching workspaces found for invite");
  return targetIds[0];
}

// ---------------------------------------------------------------------------
// Cloudflare Worker Export (fetch + scheduled cron + email worker)
// ---------------------------------------------------------------------------
export default {
  fetch: app.fetch,
  async scheduled(controller: ScheduledController, env: EnvBindings, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
        await ensureD1Schema(env.DB);
        if (controller.cron === "0 * * * *") {
          const dispatched = await dispatchScheduledSyncs(env, controller.scheduledTime);
          console.log(JSON.stringify({ level: "info", message: "scheduled syncs dispatched", dispatched }));
          return;
        }
        // Daily: fatigue alerts on the data the hourly syncs keep fresh.
        const endDate = new Date(controller.scheduledTime).toISOString().slice(0, 10);
        const workspaces = await env.DB.prepare(`SELECT id FROM workspaces`).all<{ id: string }>();
        for (const ws of workspaces.results ?? []) {
          const wdb = WorkspaceDB.openSystem(env.DB, ws.id, `cron:${controller.cron}`);
          const fatigued = await detectThreeDayFatigue(wdb, endDate);
          if (fatigued.length > 0 && env.WORKSPACE_AGENT) {
            const stub = env.WORKSPACE_AGENT.get(env.WORKSPACE_AGENT.idFromName(ws.id));
            for (const f of fatigued) {
              await stub.fetch("https://do/alerts", {
                method: "POST",
                body: JSON.stringify({
                  id: `fat_${f.creativeId}_${endDate}`,
                  kind: "fatigue",
                  title: `Creative fatigue: ${f.title}`,
                  detail: f.reason,
                }),
              });
            }
          }
        }
      })(),
    );
  },
  async email(message: ForwardableEmailMessage, env: EnvBindings, ctx: ExecutionContext) {
    ctx.waitUntil(handleInboundEmail(message, env));
  },
};
