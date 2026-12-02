import {
  CaretUpDown,
  ChartBar,
  ChatTeardropText,
  FilmStrip,
  GearSix,
  List,
  MagnifyingGlass,
  PaperPlaneRight,
  Plus,
  ShieldCheck,
  SignOut,
  SquaresFour,
  UserCircle,
  UsersThree,
  X,
} from "@phosphor-icons/react";
import { EmailVerificationBanner } from "./EmailVerificationBanner.tsx";
import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useNavigate, useParams } from "react-router-dom";
import { apiFetch, type AuthUser, type WorkspaceLabel, type WorkspaceSummary } from "../lib/api.ts";
import { LabelPill } from "./LabelPill.tsx";
import { ThemeToggle } from "./ThemeToggle.tsx";
import { rememberWorkspace } from "../lib/session.ts";

export interface WorkspaceOutletContext {
  workspace: WorkspaceSummary;
  user: AuthUser;
  days: number;
  setDays: (d: number) => void;
  refreshWorkspaces: () => Promise<void>;
}

const NAV_ITEMS = [
  { to: "overview", label: "Overview", icon: SquaresFour },
  { to: "dashboards", label: "Dashboards", icon: ChartBar },
  { to: "creatives", label: "Creatives", icon: FilmStrip },
  { to: "audiences", label: "Audiences", icon: UsersThree },
  { to: "approvals", label: "Approvals", icon: ShieldCheck },
  { to: "settings", label: "Settings", icon: GearSix },
];

export function WorkspaceLayout({
  user,
  workspaces,
  refreshWorkspaces,
  onLogout,
}: {
  user: AuthUser;
  workspaces: WorkspaceSummary[];
  refreshWorkspaces: () => Promise<void>;
  onLogout: () => Promise<void>;
}) {
  const { wsId } = useParams<{ wsId: string }>();
  const navigate = useNavigate();
  const [days, setDays] = useState(30);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherQuery, setSwitcherQuery] = useState("");
  const [switcherLabel, setSwitcherLabel] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);

  // New Workspace form state
  const [newName, setNewName] = useState("");
  const [newLabelName, setNewLabelName] = useState("Client");
  const [newLabelTone, setNewLabelTone] = useState<WorkspaceLabel["tone"]>("teal");
  const [newCurrency, setNewCurrency] = useState("USD");
  const [creatingWs, setCreatingWs] = useState(false);

  // Copilot Drawer state
  const [messages, setMessages] = useState<
    Array<{ id: string; role: string; content: string; metadata?: { actionLink?: string } }>
  >([]);
  const [chatInput, setChatInput] = useState("");
  const [sendingChat, setSendingChat] = useState(false);

  const activeWorkspace = workspaces.find((w) => w.id === wsId) || workspaces[0];
  useEffect(() => {
    if (activeWorkspace) rememberWorkspace(activeWorkspace.id);
  }, [activeWorkspace?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSwitcherOpen((v) => !v);
      } else if (e.key === "Escape") {
        setSwitcherOpen(false);
        setCreateOpen(false);
        setMobileMenuOpen(false);
        setCopilotOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!copilotOpen || !activeWorkspace) return;
    apiFetch<{
      messages: Array<{ id: string; role: string; content: string; metadata?: { actionLink?: string } }>;
    }>(`/api/w/${activeWorkspace.id}/copilot/messages`)
      .then((res) => setMessages(res.messages))
      .catch(() => {});
  }, [copilotOpen, activeWorkspace?.id]);

  if (!activeWorkspace) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div className="studio-surface max-w-md p-6 text-center">
          <h1 className="font-display text-xl font-medium">No workspace found</h1>
          <p className="mt-2 text-sm" style={{ color: "var(--ink-secondary)" }}>
            Create a workspace to connect channels and view your marketing ledger.
          </p>
          <button type="button" onClick={() => setCreateOpen(true)} className="btn-primary mt-4">
            Create Workspace
          </button>
        </div>
      </div>
    );
  }

  // Current workspace first, then alphabetical, so a long list stays scannable.
  const allLabels = [...new Set(workspaces.flatMap((w) => w.labels.map((l) => l.name)))].sort((a, b) => a.localeCompare(b));
  const filteredWorkspaces = workspaces
    .filter((w) => {
      if (switcherLabel && !w.labels.some((l) => l.name === switcherLabel)) return false;
      const q = switcherQuery.trim().toLowerCase();
      if (!q) return true;
      return w.name.toLowerCase().includes(q) || w.labels.some((l) => l.name.toLowerCase().includes(q));
    })
    .sort((a, b) => {
      if (a.id === activeWorkspace.id) return -1;
      if (b.id === activeWorkspace.id) return 1;
      return a.name.localeCompare(b.name);
    });

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreatingWs(true);
    try {
      const res = await apiFetch<{ workspace: { id: string } }>("/api/workspaces", {
        method: "POST",
        body: JSON.stringify({
          name: newName.trim(),
          labels: newLabelName.trim() ? [{ name: newLabelName.trim(), tone: newLabelTone }] : [],
          currency: newCurrency,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        }),
      });
      await refreshWorkspaces();
      setNewName("");
      setCreateOpen(false);
      setSwitcherOpen(false);
      navigate(`/w/${res.workspace.id}/overview`);
    } finally {
      setCreatingWs(false);
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || sendingChat) return;
    const text = chatInput.trim();
    setChatInput("");
    setSendingChat(true);
    setMessages((prev) => [...prev, { id: `tmp_${Date.now()}`, role: "user", content: text }]);
    try {
      const res = await apiFetch<{ reply: string; actionLink?: string }>(
        `/api/w/${activeWorkspace.id}/copilot/messages`,
        {
          method: "POST",
          body: JSON.stringify({ message: text }),
        },
      );
      setMessages((prev) => [
        ...prev,
        {
          id: `rep_${Date.now()}`,
          role: "assistant",
          content: res.reply,
          metadata: res.actionLink ? { actionLink: res.actionLink } : undefined,
        },
      ]);
    } finally {
      setSendingChat(false);
    }
  };

  return (
    <div className="flex min-h-screen" style={{ backgroundColor: "var(--bg-canvas)", color: "var(--ink-primary)" }}>
      {/* Desktop Persistent Sidebar (> 1024px) & Tablet Collapsible Rail (640px-1024px) */}
      <aside
        aria-label="Workspace navigation"
        className="sticky top-0 hidden h-screen shrink-0 flex-col border-r sm:flex sm:w-20 lg:w-64"
        style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-surface)" }}
      >
        <div className="border-b p-3 lg:p-4" style={{ borderColor: "var(--border-subtle)" }}>
          <button
            type="button"
            onClick={() => setSwitcherOpen(true)}
            aria-label={`Switch workspace. Active workspace: ${activeWorkspace.name}`}
            className="flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left transition-colors hover:opacity-90"
            style={{ borderColor: "var(--border-control)", backgroundColor: "var(--bg-canvas)" }}
          >
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-semibold">{activeWorkspace.name}</p>
              <div className="mt-1 hidden flex-wrap gap-1 lg:flex">
                {activeWorkspace.labels.slice(0, 2).map((lbl) => (
                  <LabelPill key={lbl.name} label={lbl} />
                ))}
              </div>
            </div>
            <CaretUpDown size={16} className="shrink-0" style={{ color: "var(--ink-secondary)" }} aria-hidden="true" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 p-2 lg:p-3">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={`/w/${activeWorkspace.id}/${to}`}
              className={({ isActive }) =>
                `flex min-h-[44px] items-center justify-center gap-3 rounded-md px-3 text-sm font-medium transition-colors lg:justify-start ${
                  isActive ? "font-semibold" : ""
                }`
              }
              style={({ isActive }) => ({
                backgroundColor: isActive ? "var(--brand-teal-tint)" : "transparent",
                color: isActive ? "var(--brand-teal)" : "var(--ink-primary)",
              })}
            >
              <Icon size={20} aria-hidden="true" />
              <span className="hidden lg:inline">{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="space-y-3 border-t p-3 lg:p-4" style={{ borderColor: "var(--border-subtle)" }}>
          <div className="hidden items-center justify-between lg:flex">
            <span className="truncate text-xs" style={{ color: "var(--ink-secondary)" }}>
              {user.email}
            </span>
          </div>
          <Link
            to="/account"
            aria-label="Account"
            className="flex min-h-[44px] items-center justify-center gap-2 rounded-md px-3 text-sm font-medium lg:justify-start"
          >
            <UserCircle size={20} aria-hidden="true" />
            <span className="hidden lg:inline">Account</span>
          </Link>
          <div className="flex flex-col items-center gap-2 lg:flex-row lg:justify-between">
            <ThemeToggle />
            <button
              type="button"
              onClick={() => void onLogout()}
              aria-label="Sign out"
              className="btn-secondary px-3 text-xs"
            >
              <SignOut size={16} aria-hidden="true" />
              <span className="hidden lg:inline">Sign out</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Global Scope Header: always shows active workspace + label guard */}
        <header
          className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 md:px-6"
          style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-surface)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSwitcherOpen(true)}
              className="flex min-h-[44px] items-center gap-2 rounded-md border px-2.5 text-left sm:hidden"
              style={{ borderColor: "var(--border-control)" }}
            >
              <span className="max-w-[140px] truncate font-display text-sm font-semibold">
                {activeWorkspace.name}
              </span>
              <CaretUpDown size={14} aria-hidden="true" />
            </button>

            <div className="hidden items-center gap-2 sm:flex">
              <span className="font-display text-base font-semibold">{activeWorkspace.name}</span>
              {activeWorkspace.labels.map((lbl) => (
                <LabelPill key={lbl.name} label={lbl} />
              ))}
              <span className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                {activeWorkspace.currency} · {activeWorkspace.role}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="global-days" className="sr-only">
              Date window
            </label>
            <select
              id="global-days"
              className="studio-input w-auto py-1.5 text-sm"
              style={{ minHeight: "44px" }}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            >
              <option value={7}>Last 7 days</option>
              <option value={14}>Last 14 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
              <option value={365}>Last 365 days (YTD)</option>
            </select>

            <button
              type="button"
              onClick={() => setCopilotOpen(true)}
              className="btn-teal px-3 text-sm"
            >
              <ChatTeardropText size={18} aria-hidden="true" />
              <span className="hidden md:inline">Ask Copilot</span>
            </button>
          </div>
        </header>

        <main className="mobile-nav-pad mx-auto w-full max-w-7xl flex-1 px-4 py-6 md:px-6">
          <EmailVerificationBanner user={user} />
          <Outlet
            context={
              {
                workspace: activeWorkspace,
                user,
                days,
                setDays,
                refreshWorkspaces,
              } satisfies WorkspaceOutletContext
            }
          />
        </main>
      </div>

      {/* Narrow Mobile Bottom Navigation (< 640px) with explicit labels & safe-area inset */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t sm:hidden"
        style={{
          borderColor: "var(--border-subtle)",
          backgroundColor: "var(--bg-surface)",
          paddingBottom: "env(safe-area-inset-bottom, 0px)",
        }}
      >
        {[
          { to: "overview", label: "Overview", icon: SquaresFour },
          { to: "creatives", label: "Creatives", icon: FilmStrip },
          { to: "approvals", label: "Approvals", icon: ShieldCheck },
        ].map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={`/w/${activeWorkspace.id}/${to}`}
            className="flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-xs font-medium"
            style={({ isActive }) => ({
              color: isActive ? "var(--brand-teal)" : "var(--ink-secondary)",
            })}
          >
            <Icon size={20} aria-hidden="true" />
            <span>{label}</span>
          </NavLink>
        ))}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          className="flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-xs font-medium"
          style={{ color: "var(--ink-secondary)" }}
        >
          <List size={20} aria-hidden="true" />
          <span>Menu</span>
        </button>
      </nav>

      {/* Mobile Secondary Menu Drawer */}
      {mobileMenuOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Workspace menu"
          className="fixed inset-0 z-40 flex items-end bg-black/50 sm:hidden"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="w-full rounded-t-xl p-5"
            style={{ backgroundColor: "var(--bg-surface)", boxShadow: "var(--overlay-shadow)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <span className="font-display text-lg font-medium">More Views</span>
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => setMobileMenuOpen(false)}
                className="btn-secondary min-h-[44px] w-[44px] p-0"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="space-y-2">
              {["dashboards", "audiences", "settings"].map((slug) => (
                <Link
                  key={slug}
                  to={`/w/${activeWorkspace.id}/${slug}`}
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex min-h-[44px] items-center rounded-md border px-4 text-sm font-medium capitalize"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  {slug}
                </Link>
              ))}
              <Link
                to="/account"
                onClick={() => setMobileMenuOpen(false)}
                className="flex min-h-[44px] items-center rounded-md border px-4 text-sm font-medium"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                Account
              </Link>
              <div className="flex items-center justify-between pt-3">
                <ThemeToggle />
                <button type="button" onClick={() => void onLogout()} className="btn-secondary">
                  Sign out
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Workspace Switcher Modal (Cmd+K) */}
      {switcherOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Switch workspace"
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-16"
          onClick={() => setSwitcherOpen(false)}
        >
          <div
            className="studio-surface w-full max-w-lg p-5"
            style={{ boxShadow: "var(--overlay-shadow)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display text-lg font-medium">Workspaces</h2>
              <button
                type="button"
                aria-label="Close workspace switcher"
                onClick={() => setSwitcherOpen(false)}
                className="btn-secondary min-h-[44px] w-[44px] p-0"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <p className="mt-1 text-xs" style={{ color: "var(--ink-secondary)" }}>
              {workspaces.length} workspace{workspaces.length === 1 ? "" : "s"}
              {filteredWorkspaces.length !== workspaces.length ? ` · ${filteredWorkspaces.length} shown` : ""}
            </p>
            {workspaces.length > 6 && (
            <div className="relative mt-3">
              <MagnifyingGlass
                size={16}
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-3.5"
                style={{ color: "var(--ink-secondary)" }}
              />
              <label htmlFor="ws-search" className="sr-only">
                Filter workspaces by name or label
              </label>
              <input
                id="ws-search"
                type="search"
                autoFocus
                placeholder="Filter by client name or label..."
                className="studio-input pl-9"
                value={switcherQuery}
                onChange={(e) => setSwitcherQuery(e.target.value)}
              />
            </div>
            )}
            {allLabels.length > 1 && (
              <div role="group" aria-label="Filter by label" className="mt-3 flex flex-wrap gap-1.5">
                {[null, ...allLabels].map((name) => {
                  const active = switcherLabel === name;
                  return (
                    <button
                      key={name ?? "all"}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSwitcherLabel(name)}
                      className="min-h-[36px] rounded-md border px-2.5 text-xs font-semibold"
                      style={{
                        borderColor: active ? "var(--brand-teal)" : "var(--border-subtle)",
                        backgroundColor: active ? "var(--brand-teal-tint)" : "transparent",
                        color: active ? "var(--brand-teal)" : "var(--ink-secondary)",
                      }}
                    >
                      {name ?? "All"}
                    </button>
                  );
                })}
              </div>
            )}

            <ul className="mt-4 max-h-72 space-y-2 overflow-y-auto">
              {filteredWorkspaces.length === 0 && (
                <li className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  No workspaces match.
                </li>
              )}
              {filteredWorkspaces.map((w) => (
                <li key={w.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSwitcherOpen(false);
                      navigate(`/w/${w.id}/overview`);
                    }}
                    className="flex min-h-[48px] w-full items-center justify-between rounded-md border px-3 py-2 text-left transition-colors"
                    style={{
                      borderColor:
                        w.id === activeWorkspace.id ? "var(--brand-teal)" : "var(--border-subtle)",
                      backgroundColor:
                        w.id === activeWorkspace.id ? "var(--brand-teal-tint)" : "var(--bg-canvas)",
                    }}
                  >
                    <div>
                      <p className="text-sm font-semibold">
                        {w.name}
                        {w.id === activeWorkspace.id && (
                          <span className="ml-2 text-xs font-normal" style={{ color: "var(--brand-teal)" }}>
                            Current
                          </span>
                        )}
                      </p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {w.labels.map((lbl) => (
                          <LabelPill key={lbl.name} label={lbl} />
                        ))}
                      </div>
                    </div>
                    <span className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                      {w.currency} · {w.role}
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            <button
              type="button"
              onClick={() => {
                setSwitcherOpen(false);
                setCreateOpen(true);
              }}
              className="btn-primary mt-4 w-full"
            >
              <Plus size={16} aria-hidden="true" />
              Create New Labeled Workspace
            </button>
          </div>
        </div>
      )}

      {/* New Labeled Workspace Modal */}
      {createOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Create labeled workspace"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setCreateOpen(false)}
        >
          <form
            onSubmit={handleCreateWorkspace}
            className="studio-surface w-full max-w-md space-y-4 p-6"
            style={{ boxShadow: "var(--overlay-shadow)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-medium">New Workspace</h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setCreateOpen(false)}
                className="btn-secondary min-h-[44px] w-[44px] p-0"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div>
              <label htmlFor="new-ws-name" className="mb-1 block text-sm font-medium">
                Client, Brand, or Profile Name
              </label>
              <input
                id="new-ws-name"
                type="text"
                required
                placeholder="e.g., ABOS Exhibition"
                className="studio-input"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="new-ws-label" className="mb-1 block text-sm font-medium">
                  Label
                </label>
                <input
                  id="new-ws-label"
                  type="text"
                  placeholder="Client, Retainer, JP"
                  className="studio-input"
                  value={newLabelName}
                  onChange={(e) => setNewLabelName(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="new-ws-tone" className="mb-1 block text-sm font-medium">
                  Label color
                </label>
                <select
                  id="new-ws-tone"
                  className="studio-input"
                  value={newLabelTone}
                  onChange={(e) => setNewLabelTone(e.target.value as WorkspaceLabel["tone"])}
                >
                  <option value="teal">Studio Teal</option>
                  <option value="orange">Signal Orange</option>
                  <option value="ochre">Warm Ochre</option>
                  <option value="plum">Slate Plum</option>
                  <option value="stone">Warm Stone</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="new-ws-curr" className="mb-1 block text-sm font-medium">
                Currency
              </label>
              <select
                id="new-ws-curr"
                className="studio-input"
                value={newCurrency}
                onChange={(e) => setNewCurrency(e.target.value)}
              >
                <option value="USD">USD</option>
                <option value="JPY">JPY</option>
                <option value="EUR">EUR</option>
                <option value="GBP">GBP</option>
              </select>
            </div>
            <button type="submit" disabled={creatingWs} className="btn-primary w-full">
              {creatingWs ? "Creating..." : "Create Isolated Workspace"}
            </button>
          </form>
        </div>
      )}

      {/* Slide-Over Workspace Copilot Drawer (backed by per-workspace Durable Object) */}
      {copilotOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Workspace Copilot"
          className="fixed inset-0 z-50 flex justify-end bg-black/40"
          onClick={() => setCopilotOpen(false)}
        >
          <div
            className="flex h-full w-full max-w-md flex-col border-l"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
              boxShadow: "var(--overlay-shadow)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b p-4" style={{ borderColor: "var(--border-subtle)" }}>
              <div>
                <h2 className="font-display text-lg font-medium">Workspace Copilot</h2>
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                  Isolated to {activeWorkspace.name} · Backed by Semantic Layer
                </p>
              </div>
              <button
                type="button"
                aria-label="Close Copilot"
                onClick={() => setCopilotOpen(false)}
                className="btn-secondary min-h-[44px] w-[44px] p-0"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {messages.length === 0 && (
                <div className="studio-sunken p-4 text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Ask a question about {activeWorkspace.name}, check creative fatigue, or prompt
                  &ldquo;Build a dashboard comparing Meta vs TikTok CPA&rdquo;. For deeper sessions,
                  connect your Claude, ChatGPT, or Gemini subscription via Settings &rarr; MCP.
                </div>
              )}
              {messages.map((m) => (
                <div
                  key={m.id}
                  className="rounded-lg p-3 text-sm whitespace-pre-wrap"
                  style={{
                    backgroundColor: m.role === "user" ? "var(--brand-teal-tint)" : "var(--bg-sunken)",
                    color: "var(--ink-primary)",
                  }}
                >
                  <p className="mb-1 text-xs font-semibold uppercase" style={{ color: "var(--ink-secondary)" }}>
                    {m.role === "user" ? "You" : "Ads Talk"}
                  </p>
                  <p>{m.content}</p>
                  {m.metadata?.actionLink && (
                    <Link
                      to={m.metadata.actionLink}
                      onClick={() => setCopilotOpen(false)}
                      className="mt-2 inline-block text-xs font-semibold underline"
                      style={{ color: "var(--brand-teal)" }}
                    >
                      Open generated dashboard
                    </Link>
                  )}
                </div>
              ))}
            </div>

            <form
              onSubmit={handleSendChat}
              className="flex gap-2 border-t p-3"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <label htmlFor="copilot-input" className="sr-only">
                Ask Ads Talk Copilot
              </label>
              <input
                id="copilot-input"
                type="text"
                placeholder="Ask or build a dashboard..."
                className="studio-input flex-1"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
              />
              <button
                type="submit"
                disabled={sendingChat}
                aria-label="Send message"
                className="btn-primary px-3"
              >
                <PaperPlaneRight size={18} aria-hidden="true" />
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
