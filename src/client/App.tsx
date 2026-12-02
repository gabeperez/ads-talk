import { useCallback, useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { homePathFor, loginPathFor, safeNextPath } from "./lib/session.ts";
import { WorkspaceLayout } from "./components/WorkspaceLayout.tsx";
import { trackPageView } from "./lib/analytics.ts";
import { apiFetch, type AuthUser, type WorkspaceSummary } from "./lib/api.ts";
import { ApprovalsPage } from "./pages/ApprovalsPage.tsx";
import { AudiencesPage } from "./pages/AudiencesPage.tsx";
import { AccountPage } from "./pages/AccountPage.tsx";
import {
  ForgotPasswordPage,
  InviteAcceptPage,
  LoginPage,
  ResetPasswordPage,
  SignupPage,
  VerifyEmailPage,
} from "./pages/AuthPages.tsx";
import { CreativesPage } from "./pages/CreativesPage.tsx";
import { DashboardsPage } from "./pages/DashboardsPage.tsx";
import { LandingPage } from "./pages/LandingPage.tsx";
import { DataDeletionPage, PrivacyPolicyPage, TermsOfServicePage } from "./pages/LegalPages.tsx";
import { OverviewPage } from "./pages/OverviewPage.tsx";
import { SettingsPage } from "./pages/SettingsPage.tsx";
import { SharedDashboardPage } from "./pages/SharedDashboardPage.tsx";

export function App() {
  const location = useLocation();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [ready, setReady] = useState(false);

  const loadSession = useCallback(async () => {
    try {
      const res = await apiFetch<{ user: AuthUser | null; workspaces: WorkspaceSummary[] }>(
        "/api/auth/me",
      );
      setUser(res.user);
      setWorkspaces(res.workspaces);
    } catch {
      setUser(null);
      setWorkspaces([]);
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    trackPageView(location.pathname + location.search);
  }, [location.pathname, location.search]);

  const handleLogout = async () => {
    await apiFetch("/api/auth/logout", { method: "POST" });
    setUser(null);
    setWorkspaces([]);
  };

  if (!ready) {
    return (
      <div
        className="flex min-h-screen items-center justify-center text-sm"
        style={{ backgroundColor: "var(--bg-canvas)", color: "var(--ink-secondary)" }}
      >
        Loading Ads Talk...
      </div>
    );
  }

  return (
    <Routes>
      <Route path="/" element={user ? <Navigate to={homePathFor(workspaces)} replace /> : <LandingPage />} />
      <Route path="/privacy" element={<PrivacyPolicyPage />} />
      <Route path="/terms" element={<TermsOfServicePage />} />
      <Route path="/data-deletion" element={<DataDeletionPage />} />
      <Route
        path="/login"
        element={
          user ? (
            <Navigate to={safeNextPath(location.search) ?? homePathFor(workspaces)} replace />
          ) : (
            <LoginPage onAuthSuccess={loadSession} />
          )
        }
      />
      <Route
        path="/signup"
        element={user ? <Navigate to={homePathFor(workspaces)} replace /> : <SignupPage onAuthSuccess={loadSession} />}
      />
      <Route path="/invite/:token" element={<InviteAcceptPage onAuthSuccess={loadSession} />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage onVerified={loadSession} />} />
      <Route
        path="/account"
        element={
          user ? (
            <AccountPage
              user={user}
              workspaces={workspaces}
              refreshSession={loadSession}
              onAccountDeleted={() => {
                setUser(null);
                setWorkspaces([]);
              }}
            />
          ) : (
            <Navigate to={loginPathFor(location)} replace />
          )
        }
      />
      <Route path="/share/:shareToken" element={<SharedDashboardPage />} />

      <Route
        path="/app"
        element={
          user ? <Navigate to={homePathFor(workspaces)} replace /> : <Navigate to={loginPathFor(location)} replace />
        }
      />

      <Route
        path="/w/:wsId"
        element={
          user ? (
            <WorkspaceLayout
              user={user}
              workspaces={workspaces}
              refreshWorkspaces={loadSession}
              onLogout={handleLogout}
            />
          ) : (
            <Navigate to={loginPathFor(location)} replace />
          )
        }
      >
        <Route index element={<Navigate to="overview" replace />} />
        <Route path="overview" element={<OverviewPage />} />
        <Route path="dashboards" element={<DashboardsPage />} />
        <Route path="creatives" element={<CreativesPage />} />
        <Route path="audiences" element={<AudiencesPage />} />
        <Route path="approvals" element={<ApprovalsPage />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
