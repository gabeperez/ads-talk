import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ThemeToggle } from "../components/ThemeToggle.tsx";
import { ApiError, apiFetch, type AuthUser, type WorkspaceSummary } from "../lib/api.ts";

type AccountUser = AuthUser & { emailVerified?: boolean };

function Notice({ tone, children }: { tone: "danger" | "ok"; children: React.ReactNode }) {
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

function Section({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="studio-surface p-6">
      <h2 className="font-display text-lg font-medium">{title}</h2>
      <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
        {description}
      </p>
      <div className="mt-5">{children}</div>
    </section>
  );
}

function errorText(err: unknown, fallback: string) {
  return err instanceof ApiError ? err.message : fallback;
}

export function AccountPage({
  user,
  workspaces,
  refreshSession,
  onAccountDeleted,
}: {
  user: AccountUser;
  workspaces: WorkspaceSummary[];
  refreshSession: () => Promise<void>;
  onAccountDeleted: () => void;
}) {
  const navigate = useNavigate();
  const backTo = workspaces[0] ? `/w/${workspaces[0].id}/overview` : "/app";
  const ownedWorkspaces = workspaces.filter((w) => w.role === "owner");

  // Email verification
  const [resendState, setResendState] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);
  const [resending, setResending] = useState(false);
  const resend = async () => {
    setResending(true);
    setResendState(null);
    try {
      await apiFetch("/api/auth/verify-email/resend", { method: "POST" });
      setResendState({ tone: "ok", text: `Confirmation link sent to ${user.email}.` });
    } catch (err) {
      setResendState({ tone: "danger", text: errorText(err, "Could not send the confirmation link") });
    } finally {
      setResending(false);
    }
  };

  // Change password
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwState, setPwState] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);
  const [pwSaving, setPwSaving] = useState(false);
  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwState(null);
    if (newPassword.length < 8) {
      setPwState({ tone: "danger", text: "New password must be at least 8 characters." });
      return;
    }
    setPwSaving(true);
    try {
      await apiFetch("/api/auth/password/change", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword("");
      setNewPassword("");
      setPwState({ tone: "ok", text: "Password updated. Other devices were signed out." });
    } catch (err) {
      setPwState({ tone: "danger", text: errorText(err, "Could not change the password") });
    } finally {
      setPwSaving(false);
    }
  };

  // Workspace deletion
  const [wsTarget, setWsTarget] = useState<WorkspaceSummary | null>(null);
  const [wsConfirmName, setWsConfirmName] = useState("");
  const [wsPassword, setWsPassword] = useState("");
  const [wsState, setWsState] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);
  const [wsDeleting, setWsDeleting] = useState(false);
  const deleteWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wsTarget) return;
    setWsDeleting(true);
    setWsState(null);
    try {
      await apiFetch(`/api/w/${wsTarget.id}`, {
        method: "DELETE",
        body: JSON.stringify({ confirmName: wsConfirmName, password: wsPassword }),
      });
      setWsState({ tone: "ok", text: `Deleted ${wsTarget.name} and all of its data.` });
      setWsTarget(null);
      setWsConfirmName("");
      setWsPassword("");
      await refreshSession();
    } catch (err) {
      setWsState({ tone: "danger", text: errorText(err, "Could not delete the workspace") });
    } finally {
      setWsDeleting(false);
    }
  };

  // Account deletion
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteAck, setDeleteAck] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeleteError(null);
    setDeleting(true);
    try {
      await apiFetch("/api/account/delete", { method: "POST", body: JSON.stringify({ password: deletePassword }) });
      onAccountDeleted();
      navigate("/", { replace: true });
    } catch (err) {
      setDeleteError(errorText(err, "Could not delete the account"));
      setDeleting(false);
    }
  };

  return (
    <div className="min-h-screen" style={{ backgroundColor: "var(--bg-canvas)", color: "var(--ink-primary)" }}>
      <header className="border-b" style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-surface)" }}>
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-4">
          <Link to={backTo} className="btn-secondary">
            Back to workspace
          </Link>
          <ThemeToggle />
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-6 px-4 py-8">
        <div>
          <h1 className="font-display text-2xl font-medium">Account</h1>
          <p className="mt-1 text-sm" style={{ color: "var(--ink-secondary)" }}>
            Signed in as {user.displayName} ({user.email})
          </p>
        </div>

        <Section title="Email address" description="A confirmed email is required to connect ad platforms and approve spend.">
          {user.emailVerified ? (
            <p className="text-sm">
              <strong>{user.email}</strong> is confirmed.
            </p>
          ) : (
            <div className="space-y-3">
              <p className="text-sm">
                <strong>{user.email}</strong> is not confirmed yet.
              </p>
              {resendState && <Notice tone={resendState.tone}>{resendState.text}</Notice>}
              <button type="button" className="btn-secondary" disabled={resending} onClick={() => void resend()}>
                {resending ? "Sending..." : "Send confirmation link"}
              </button>
            </div>
          )}
        </Section>

        <Section title="Change password" description="Changing your password signs out every other device.">
          <form onSubmit={changePassword} className="space-y-4">
            {pwState && <Notice tone={pwState.tone}>{pwState.text}</Notice>}
            <div>
              <label htmlFor="acct-current-pw" className="mb-1.5 block text-sm font-medium">
                Current password
              </label>
              <input
                id="acct-current-pw"
                type="password"
                required
                autoComplete="current-password"
                className="studio-input"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="acct-new-pw" className="mb-1.5 block text-sm font-medium">
                New password (8+ characters)
              </label>
              <input
                id="acct-new-pw"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                className="studio-input"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </div>
            <button type="submit" className="btn-primary" disabled={pwSaving}>
              {pwSaving ? "Saving..." : "Update password"}
            </button>
          </form>
        </Section>

        <Section
          title="Delete a workspace"
          description="Owners can permanently delete a workspace: its connections, encrypted credentials, metrics, creatives, uploaded files, dashboards, plans, and audit log."
        >
          {wsState && (
            <div className="mb-4">
              <Notice tone={wsState.tone}>{wsState.text}</Notice>
            </div>
          )}
          {ownedWorkspaces.length === 0 ? (
            <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
              You do not own any workspaces.
            </p>
          ) : (
            <ul className="space-y-2">
              {ownedWorkspaces.map((ws) => (
                <li
                  key={ws.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-md border px-4 py-3"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <span className="text-sm font-medium">{ws.name}</span>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setWsTarget(ws);
                      setWsConfirmName("");
                      setWsPassword("");
                      setWsState(null);
                    }}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}
          {wsTarget && (
            <form onSubmit={deleteWorkspace} className="mt-5 space-y-4 border-t pt-5" style={{ borderColor: "var(--border-subtle)" }}>
              <p className="text-sm">
                This permanently deletes <strong>{wsTarget.name}</strong> for every member. It cannot be undone.
              </p>
              <div>
                <label htmlFor="ws-del-name" className="mb-1.5 block text-sm font-medium">
                  Type the workspace name to confirm
                </label>
                <input
                  id="ws-del-name"
                  type="text"
                  required
                  autoComplete="off"
                  className="studio-input"
                  value={wsConfirmName}
                  onChange={(e) => setWsConfirmName(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="ws-del-pw" className="mb-1.5 block text-sm font-medium">
                  Your password
                </label>
                <input
                  id="ws-del-pw"
                  type="password"
                  required
                  autoComplete="current-password"
                  className="studio-input"
                  value={wsPassword}
                  onChange={(e) => setWsPassword(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={wsDeleting || wsConfirmName.trim() !== wsTarget.name.trim()}
                  style={{ backgroundColor: "var(--status-danger)", borderColor: "var(--status-danger)" }}
                >
                  {wsDeleting ? "Deleting..." : "Delete workspace permanently"}
                </button>
                <button type="button" className="btn-secondary" onClick={() => setWsTarget(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </Section>

        <Section
          title="Delete your account"
          description="Removes your sign-in, sessions, workspace memberships, and AI assistant (MCP) tokens. Workspaces where you are the only owner are deleted with all of their data. Workspaces with another owner keep running and record that you left."
        >
          {!deleteOpen ? (
            <button type="button" className="btn-secondary" onClick={() => setDeleteOpen(true)}>
              Delete my account
            </button>
          ) : (
            <form onSubmit={deleteAccount} className="space-y-4">
              {deleteError && <Notice tone="danger">{deleteError}</Notice>}
              {ownedWorkspaces.length > 0 && (
                <p className="text-sm">
                  You own: {ownedWorkspaces.map((w) => w.name).join(", ")}. Any of these without another owner will be
                  deleted.
                </p>
              )}
              <div>
                <label htmlFor="acct-del-pw" className="mb-1.5 block text-sm font-medium">
                  Enter your password to confirm
                </label>
                <input
                  id="acct-del-pw"
                  type="password"
                  required
                  autoComplete="current-password"
                  className="studio-input"
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                />
              </div>
              <label className="flex min-h-[44px] items-center gap-2 text-sm">
                <input type="checkbox" checked={deleteAck} onChange={(e) => setDeleteAck(e.target.checked)} />I understand
                this cannot be undone.
              </label>
              <div className="flex flex-wrap gap-3">
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={deleting || !deleteAck}
                  style={{ backgroundColor: "var(--status-danger)", borderColor: "var(--status-danger)" }}
                >
                  {deleting ? "Deleting..." : "Delete my account permanently"}
                </button>
                <button type="button" className="btn-secondary" onClick={() => setDeleteOpen(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </Section>
      </main>
    </div>
  );
}
