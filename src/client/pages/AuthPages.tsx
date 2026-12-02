import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ThemeToggle } from "../components/ThemeToggle.tsx";
import { safeNextPath } from "../lib/session.ts";
import { TurnstileWidget, useTurnstileSiteKey } from "../components/TurnstileWidget.tsx";
import { trackSignupConversion } from "../lib/analytics.ts";
import { ApiError, apiFetch } from "../lib/api.ts";

function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen px-4 py-10" style={{ backgroundColor: "var(--bg-canvas)", color: "var(--ink-primary)" }}>
      <div className="mx-auto flex max-w-md items-center justify-between pb-8">
        <Link to="/" className="font-display text-xl font-semibold">
          Ads Talk
        </Link>
        <ThemeToggle />
      </div>
      <main className="studio-surface mx-auto max-w-md p-7">
        <h1 className="font-display text-2xl font-medium">{title}</h1>
        <p className="mt-1.5 text-sm" style={{ color: "var(--ink-secondary)" }}>
          {subtitle}
        </p>
        <div className="mt-6">{children}</div>
      </main>
    </div>
  );
}

export function LoginPage({ onAuthSuccess }: { onAuthSuccess: () => Promise<void> }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const siteKey = useTurnstileSiteKey();
  const [captchaRequired, setCaptchaRequired] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (captchaRequired && siteKey && !turnstileToken) {
      setError("Complete the human check first.");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, turnstileToken: turnstileToken || undefined }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; captchaRequired?: boolean };
      if (!res.ok) {
        if (data.captchaRequired) {
          setCaptchaRequired(true);
          setTurnstileToken(null);
          setAttempt((n) => n + 1);
        }
        throw new ApiError(res.status, data.error || `Sign in failed (${res.status})`);
      }
      await onAuthSuccess();
      // Same-site paths only, so a crafted ?next= link cannot send people off the site.
      navigate(safeNextPath(window.location.search) ?? "/app", { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sign in failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell title="Sign in to Ads Talk" subtitle="Access your workspaces, creative boards, and approval queue.">
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-md border p-3 text-sm"
            style={{
              backgroundColor: "var(--status-danger-tint)",
              borderColor: "var(--status-danger)",
              color: "var(--status-danger)",
            }}
          >
            {error}
          </div>
        )}
        <div>
          <label htmlFor="login-email" className="mb-1.5 block text-sm font-medium">
            Email address
          </label>
          <input
            id="login-email"
            type="email"
            required
            autoComplete="email"
            className="studio-input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="login-password" className="mb-1.5 block text-sm font-medium">
            Password
          </label>
          <input
            id="login-password"
            type="password"
            required
            autoComplete="current-password"
            className="studio-input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <div className="mt-2 text-right">
            <Link to="/forgot-password" className="text-sm underline" style={{ color: "var(--brand-teal)" }}>
              Forgot password?
            </Link>
          </div>
        </div>
        {captchaRequired && siteKey && (
          // Remount after each failed attempt so a fresh token is issued.
          <TurnstileWidget key={attempt} siteKey={siteKey} onToken={setTurnstileToken} />
        )}
        <button type="submit" disabled={loading} className="btn-primary w-full">
          {loading ? "Signing in..." : "Sign in"}
        </button>
      </form>
      <p className="mt-5 text-center text-sm" style={{ color: "var(--ink-secondary)" }}>
        New to Ads Talk?{" "}
        <Link to="/signup" className="font-semibold underline" style={{ color: "var(--brand-teal)" }}>
          Create a workspace
        </Link>
      </p>
    </AuthShell>
  );
}

export function SignupPage({
  onAuthSuccess,
  inviteToken,
  lockedEmail,
  inviteOrgName,
  inviteRole,
}: {
  onAuthSuccess: () => Promise<void>;
  inviteToken?: string;
  lockedEmail?: string;
  inviteOrgName?: string;
  inviteRole?: string;
}) {
  const navigate = useNavigate();
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState(lockedEmail || "");
  const [password, setPassword] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [workspaceLabel, setWorkspaceLabel] = useState("Client");
  const [currency, setCurrency] = useState("USD");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const siteKey = useTurnstileSiteKey();
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileRound, setTurnstileRound] = useState(0);

  useEffect(() => {
    if (lockedEmail) setEmail(lockedEmail);
  }, [lockedEmail]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (siteKey && !turnstileToken) {
      setError("Complete the human check first.");
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ defaultWorkspaceId: string }>("/api/auth/signup", {
        method: "POST",
        body: JSON.stringify({
          displayName,
          email,
          password,
          firstWorkspaceName: workspaceName || undefined,
          firstWorkspaceLabel: workspaceLabel || undefined,
          currency,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
          inviteToken,
          turnstileToken: turnstileToken || undefined,
        }),
      });
      trackSignupConversion();
      await onAuthSuccess();
      navigate(`/w/${res.defaultWorkspaceId}/overview`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create account");
      // Turnstile tokens are single use, so issue a new one for the retry.
      setTurnstileToken(null);
      setTurnstileRound((n) => n + 1);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell
      title={inviteToken ? `Join ${inviteOrgName || "Ads Talk"}` : "Create your first workspace"}
      subtitle={
        inviteToken
          ? `You have been invited as ${inviteRole || "a member"}. Set your password to join.`
          : "Set up an isolated workspace for your agency, brand, or client."
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-md border p-3 text-sm"
            style={{
              backgroundColor: "var(--status-danger-tint)",
              borderColor: "var(--status-danger)",
              color: "var(--status-danger)",
            }}
          >
            {error}
          </div>
        )}
        <div>
          <label htmlFor="signup-name" className="mb-1.5 block text-sm font-medium">
            Full name
          </label>
          <input
            id="signup-name"
            type="text"
            required
            className="studio-input"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="signup-email" className="mb-1.5 block text-sm font-medium">
            Work email
          </label>
          <input
            id="signup-email"
            type="email"
            required
            disabled={Boolean(lockedEmail)}
            className="studio-input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="signup-password" className="mb-1.5 block text-sm font-medium">
            Password (8+ characters)
          </label>
          <input
            id="signup-password"
            type="password"
            required
            minLength={8}
            className="studio-input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>

        {!inviteToken && (
          <div className="space-y-4 border-t pt-4" style={{ borderColor: "var(--border-subtle)" }}>
            <div>
              <label htmlFor="signup-ws" className="mb-1.5 block text-sm font-medium">
                First workspace name
              </label>
              <input
                id="signup-ws"
                type="text"
                required
                placeholder="e.g., Monolith Client A or My SaaS"
                className="studio-input"
                value={workspaceName}
                onChange={(e) => setWorkspaceName(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="signup-label" className="mb-1.5 block text-sm font-medium">
                  Workspace label
                </label>
                <input
                  id="signup-label"
                  type="text"
                  className="studio-input"
                  value={workspaceLabel}
                  onChange={(e) => setWorkspaceLabel(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="signup-currency" className="mb-1.5 block text-sm font-medium">
                  Currency
                </label>
                <select
                  id="signup-currency"
                  className="studio-input"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                >
                  <option value="USD">USD</option>
                  <option value="JPY">JPY</option>
                  <option value="EUR">EUR</option>
                  <option value="GBP">GBP</option>
                </select>
              </div>
            </div>
          </div>
        )}

        {siteKey && <TurnstileWidget key={turnstileRound} siteKey={siteKey} onToken={setTurnstileToken} />}

        <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
          By creating an account you agree to the{" "}
          <Link to="/terms" className="underline">
            Terms
          </Link>{" "}
          and{" "}
          <Link to="/privacy" className="underline">
            Privacy Policy
          </Link>
          .
        </p>

        <button type="submit" disabled={loading} className="btn-primary w-full">
          {loading ? "Setting up workspace..." : inviteToken ? "Accept Invite & Join" : "Create Workspace"}
        </button>
      </form>
      {!inviteToken && (
        <p className="mt-5 text-center text-sm" style={{ color: "var(--ink-secondary)" }}>
          Already have an account?{" "}
          <Link to="/login" className="font-semibold underline" style={{ color: "var(--brand-teal)" }}>
            Sign in
          </Link>
        </p>
      )}
    </AuthShell>
  );
}

export function InviteAcceptPage({ onAuthSuccess }: { onAuthSuccess: () => Promise<void> }) {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [invite, setInvite] = useState<{
    email: string;
    role: string;
    org_name: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!token) return;
    apiFetch<{ invite: { email: string; role: string; org_name: string } }>(`/api/invites/${token}`)
      .then((res) => setInvite(res.invite))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Invite not found"))
      .finally(() => setLoading(false));
  }, [token]);

  if (loading) {
    return (
      <AuthShell title="Checking invitation" subtitle="Verifying your workspace invite link...">
        <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
          Loading invitation details...
        </p>
      </AuthShell>
    );
  }

  if (error || !invite) {
    return (
      <AuthShell title="Invitation unavailable" subtitle="This link may have expired or been revoked.">
        <p className="text-sm" style={{ color: "var(--status-danger)" }}>
          {error || "Invite link not found."}
        </p>
        <button type="button" onClick={() => navigate("/login")} className="btn-secondary mt-5 w-full">
          Go to Sign In
        </button>
      </AuthShell>
    );
  }

  return (
    <SignupPage
      onAuthSuccess={onAuthSuccess}
      inviteToken={token}
      lockedEmail={invite.email}
      inviteOrgName={invite.org_name}
      inviteRole={invite.role}
    />
  );
}

function FormAlert({ tone, children }: { tone: "danger" | "ok"; children: React.ReactNode }) {
  const danger = tone === "danger";
  return (
    <div
      role={danger ? "alert" : "status"}
      className="rounded-md border p-3 text-sm"
      style={{
        backgroundColor: danger ? "var(--status-danger-tint)" : "var(--brand-teal-tint)",
        borderColor: danger ? "var(--status-danger)" : "var(--brand-teal)",
        color: danger ? "var(--status-danger)" : "var(--ink-primary)",
      }}
    >
      {children}
    </div>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{ message: string }>("/api/auth/password/forgot", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      setSent(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not send the reset link");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell title="Reset your password" subtitle="Enter your account email and we will send a reset link.">
      {sent ? (
        <FormAlert tone="ok">{sent}</FormAlert>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && <FormAlert tone="danger">{error}</FormAlert>}
          <div>
            <label htmlFor="forgot-email" className="mb-1.5 block text-sm font-medium">
              Email address
            </label>
            <input
              id="forgot-email"
              type="email"
              required
              autoComplete="email"
              className="studio-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <button type="submit" disabled={loading} className="btn-primary w-full">
            {loading ? "Sending..." : "Send reset link"}
          </button>
        </form>
      )}
      <p className="mt-5 text-center text-sm" style={{ color: "var(--ink-secondary)" }}>
        <Link to="/login" className="font-semibold underline" style={{ color: "var(--brand-teal)" }}>
          Back to sign in
        </Link>
      </p>
    </AuthShell>
  );
}

// The emailed link goes through /api/auth/link/reset, which stores the token in an HttpOnly
// cookie and redirects here, so the token is never in this page's URL.
export function ResetPasswordPage() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    setLoading(true);
    try {
      await apiFetch("/api/auth/password/reset", {
        method: "POST",
        body: JSON.stringify({ password }),
      });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reset the password");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell title="Choose a new password" subtitle="Every device signed in to this account will be signed out.">
      {done ? (
        <div className="space-y-4">
          <FormAlert tone="ok">Your password is updated. Sign in with the new password.</FormAlert>
          <Link to="/login" className="btn-primary w-full">
            Go to sign in
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <FormAlert tone="danger">
              {error}{" "}
              <Link to="/forgot-password" className="underline">
                Request a new link
              </Link>
            </FormAlert>
          )}
          <div>
            <label htmlFor="reset-password" className="mb-1.5 block text-sm font-medium">
              New password (8+ characters)
            </label>
            <input
              id="reset-password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              className="studio-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="reset-confirm" className="mb-1.5 block text-sm font-medium">
              Repeat new password
            </label>
            <input
              id="reset-confirm"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              className="studio-input"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          <button type="submit" disabled={loading} className="btn-primary w-full">
            {loading ? "Saving..." : "Set new password"}
          </button>
        </form>
      )}
    </AuthShell>
  );
}

// The token is single use and lives in an HttpOnly cookie set by /api/auth/link/verify, so one
// request is shared across effect re-runs (StrictMode) for the life of the page.
let verifyRequest: Promise<unknown> | null = null;

export function VerifyEmailPage({ onVerified }: { onVerified: () => Promise<void> }) {
  const [state, setState] = useState<"working" | "done" | "error">("working");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    verifyRequest ??= apiFetch("/api/auth/verify-email", { method: "POST", body: JSON.stringify({}) });
    verifyRequest
      .then(async () => {
        if (!active) return;
        setState("done");
        await onVerified();
      })
      .catch((err) => {
        if (!active) return;
        setState("error");
        setError(err instanceof ApiError ? err.message : "Could not confirm your email");
      });
    return () => {
      active = false;
    };
  }, [onVerified]);

  return (
    <AuthShell title="Confirm your email" subtitle="Confirmed addresses can connect ad platforms and approve spend.">
      {state === "working" && (
        <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
          Confirming...
        </p>
      )}
      {state === "done" && <FormAlert tone="ok">Your email is confirmed.</FormAlert>}
      {state === "error" && <FormAlert tone="danger">{error} Sign in and use the banner to send a new link.</FormAlert>}
      <Link to="/app" className="btn-secondary mt-5 w-full">
        Continue to Ads Talk
      </Link>
    </AuthShell>
  );
}
