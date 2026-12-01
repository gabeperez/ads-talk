import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ThemeToggle } from "../components/ThemeToggle.tsx";

function LegalLayout({ title, updated, children }: { title: string; updated: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen" style={{ backgroundColor: "var(--bg-canvas)", color: "var(--ink-primary)" }}>
      <header className="border-b" style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-surface)" }}>
        <div className="mx-auto flex max-w-4xl items-center justify-between px-5 py-4">
          <Link to="/" className="font-display text-xl font-semibold">
            Ads Talk
          </Link>
          <div className="flex items-center gap-3">
            <ThemeToggle />
            <Link to="/login" className="btn-secondary">
              Sign in
            </Link>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-5 py-12">
        <h1 className="font-display text-3xl font-medium">{title}</h1>
        <p className="mt-2 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
          Last updated: {updated}
        </p>
        <div className="mt-8 space-y-6 text-sm leading-relaxed md:text-base" style={{ color: "var(--ink-primary)" }}>
          {children}
        </div>
      </main>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="font-display text-xl font-medium">{title}</h2>
      <div className="mt-2 space-y-3" style={{ color: "var(--ink-secondary)" }}>
        {children}
      </div>
    </section>
  );
}

const linkStyle = { color: "var(--brand-teal)" };

export function PrivacyPolicyPage() {
  return (
    <LegalLayout title="Privacy Policy" updated="2026-12-01">
      <Section title="1. Data We Collect and Process">
        <p>
          Account data: your email address, display name, a salted PBKDF2 hash of your password (never the
          password itself), sign-in sessions, and whether you have confirmed your email.
        </p>
        <p>
          Workspace data: workspace settings, team members and invites, dashboards, campaign plans, guardrail
          settings, and an audit log of changes. It also includes the advertising, organic social, and web
          analytics data you authorize through OAuth, System User tokens, CSV uploads, or forwarded report
          emails. Sources can include the Meta Marketing API, Instagram and Facebook Insights, Google
          Analytics 4, Google Ads, YouTube Analytics, TikTok, LinkedIn, and the X Ads API. Creative images and
          videos you upload or that a connection syncs are stored as files.
        </p>
        <p>
          When you connect Meta, we store your app-scoped Meta user ID with the connection so we can honor
          deletion requests that Meta sends on your behalf.
        </p>
      </Section>

      <Section title="2. Where Data Is Stored and How It Is Protected">
        <p>
          Ads Talk runs on Cloudflare Workers. Records live in a Cloudflare D1 database, uploaded and synced
          files live in a private Cloudflare R2 bucket under a separate prefix for each workspace, and in-app
          copilot conversations live in Cloudflare Durable Object storage dedicated to each workspace.
        </p>
        <p>
          Every query is scoped to a single workspace. OAuth tokens, platform credentials, and bring-your-own
          AI keys are encrypted with AES-256-GCM using a key unique to each workspace, which is itself wrapped
          by a master key held as a Cloudflare secret. Password reset and email confirmation links are single
          use and stored only as hashes. We do not share one customer's ad or revenue data with another
          customer, and we do not use workspace data to train AI models.
        </p>
      </Section>

      <Section title="3. Service Providers and AI">
        <p>
          Cloudflare hosts the application and data, delivers transactional email (sign-up confirmation,
          password reset, and team invites), receives forwarded report emails, and provides Cloudflare
          Turnstile, which checks that sign-ups and repeated sign-in attempts come from a person.
        </p>
        <p>
          AI tagging of creatives sends the creative's title, caption, media type, and duration to Google
          Gemini, either directly or through Cloudflare AI Gateway, using the instance operator's key or a key
          your workspace supplies.
        </p>
        <p>
          When you connect Ads Talk to an external AI assistant (such as Claude, ChatGPT, or Gemini through the
          Model Context Protocol), the assistant receives only the workspace data it queries, limited to the
          workspaces and read or draft scope you approved. Its use of that data is governed by your agreement
          with that provider. You can revoke these connections at any time.
        </p>
      </Section>

      <Section title="4. Analytics, Advertising Pixels, and External Transmission">
        <p>
          When the instance operator configures them, the Ads Talk web app loads Google Analytics 4, the Google
          Ads tag, the Meta Pixel, the X Pixel, and the TikTok Pixel. On every page view, including pages inside
          the signed-in app, your browser sends these providers the page address, the referring page, browser
          and device details, your IP address, and cookie or device identifiers they set. When you create an
          account, a sign-up conversion event is also sent. Passwords and the contents of your workspaces are
          not sent to these providers. Links in our emails pass their one-time tokens through our server and
          never appear in a page address these tags can read.
        </p>
        <p>
          The recipients are Google LLC (Google Analytics 4 and Google Ads), Meta Platforms, Inc. (Meta Pixel), X
          Corp. (X Pixel), and TikTok (TikTok Pixel). Each uses the data under its own privacy policy, including
          to measure and improve advertising. You can limit this with browser tracking protection, by blocking
          third-party cookies, or with the opt-out tools each provider offers.
        </p>
      </Section>

      <Section title="5. Retention and Deletion">
        <p>
          You control deletion directly in the app:
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>Removing a connection deletes it and its encrypted credentials.</li>
          <li>
            Workspace owners can delete a workspace from the{" "}
            <Link to="/account" className="underline" style={linkStyle}>
              Account page
            </Link>
            . This deletes its database records (connections, credentials, metrics, creatives, dashboards,
            plans, members, and audit log) and every file stored under that workspace in R2.
          </li>
          <li>
            Deleting your account removes your sessions, workspace memberships, and AI assistant tokens, deletes
            every workspace where you are the only owner, and replaces your email, name, and password with an
            anonymous placeholder. Workspaces with another owner keep an audit entry that a member left.
          </li>
          <li>
            Removing Ads Talk from your Facebook settings, or sending a deletion request through Meta, deletes
            every connection authorized by your Meta account and its credentials. See the{" "}
            <Link to="/data-deletion" className="underline" style={linkStyle}>
              Data Deletion page
            </Link>
            .
          </li>
        </ul>
        <p>
          Sign-in sessions expire after 14 days. Deleted records can remain in Cloudflare D1 point-in-time
          recovery history for a limited period before they expire.
        </p>
      </Section>
    </LegalLayout>
  );
}

export function TermsOfServicePage() {
  return (
    <LegalLayout title="Terms of Service" updated="2026-12-01">
      <Section title="1. Authorized Platform Use">
        <p>
          By connecting ad accounts, social profiles, or analytics properties to Ads Talk, you represent that
          you are authorized by the account owner to access reporting data and stage or manage campaigns in
          accordance with each platform's developer and advertising policies.
        </p>
      </Section>
      <Section title="2. Human Approval of Advertising Spend">
        <p>
          Ads Talk enforces draft-first and PAUSED-by-default campaign staging behind workspace budget
          guardrails. Approving or activating a campaign requires a confirmed email address and an admin role.
          You remain solely responsible for reviewing spend caps, targeting, creatives, and compliance before
          approving or activating any live advertising spend.
        </p>
      </Section>
      <Section title="3. Accounts and Acceptable Use">
        <p>
          Keep your password private and use a real email address you control. Do not attempt to access
          another customer's workspace, probe or overload the service, or automate sign-ups or sign-ins.
          Requests are rate limited, and automated or abusive traffic may be blocked.
        </p>
      </Section>
      <Section title="4. Ending Your Use">
        <p>
          You can delete your account or any workspace you own at any time from the Account page. Deletion is
          permanent and is described in the{" "}
          <Link to="/privacy" className="underline" style={linkStyle}>
            Privacy Policy
          </Link>
          .
        </p>
      </Section>
      <Section title="5. Self-Hosted Deployments">
        <p>
          When you self-host Ads Talk on your own Cloudflare account, you control all databases, encryption
          keys, and platform developer credentials for your deployment.
        </p>
      </Section>
    </LegalLayout>
  );
}

interface DeletionStatus {
  confirmationCode: string;
  provider: string;
  status: "received" | "completed" | "failed";
  connectionsDeleted: number;
  detail: string | null;
  requestedAt: string;
  completedAt: string | null;
}

function describeStatus(s: DeletionStatus): string {
  if (s.status === "completed") {
    return s.connectionsDeleted > 0
      ? `Completed. We deleted ${s.connectionsDeleted} connection${s.connectionsDeleted === 1 ? "" : "s"} authorized by your account, including the stored access credentials.`
      : "Completed. We found no connections authorized by your account, so there was nothing to delete.";
  }
  if (s.status === "failed") {
    return s.detail || "The deletion hit an error. It has been logged for the operator to finish.";
  }
  return "Received and in progress.";
}

export function DataDeletionPage() {
  const [params] = useSearchParams();
  const code = params.get("code");
  const [status, setStatus] = useState<DeletionStatus | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  useEffect(() => {
    if (!code) return;
    let active = true;
    fetch(`/api/legal/data-deletion/${encodeURIComponent(code)}`)
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as { request?: DeletionStatus; error?: string };
        if (!active) return;
        if (res.ok && data.request) setStatus(data.request);
        else setLookupError(data.error || "We could not find that confirmation code.");
      })
      .catch(() => {
        if (active) setLookupError("Could not load the request status. Try again shortly.");
      });
    return () => {
      active = false;
    };
  }, [code]);

  return (
    <LegalLayout title="Data Deletion" updated="2026-12-01">
      {code && (
        <div
          className="studio-surface p-4"
          role="status"
          style={{ borderColor: "var(--brand-teal)", backgroundColor: "var(--brand-teal-tint)" }}
        >
          <p className="font-semibold">Deletion request status</p>
          <p className="mt-1 font-mono-num text-xs">Confirmation code: {code}</p>
          {status && (
            <>
              <p className="mt-2 text-sm">{describeStatus(status)}</p>
              <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                Requested {status.requestedAt.slice(0, 16).replace("T", " ")} UTC
                {status.completedAt ? `, completed ${status.completedAt.slice(0, 16).replace("T", " ")} UTC` : ""}
              </p>
            </>
          )}
          {lookupError && <p className="mt-2 text-sm">{lookupError}</p>}
          {!status && !lookupError && <p className="mt-2 text-sm">Loading status...</p>}
        </div>
      )}
      <Section title="How to Delete Your Data">
        <ol className="list-decimal space-y-2 pl-5">
          <li>
            To remove one platform, sign in and open <strong>Workspace Settings, Connections</strong>, then
            disconnect it. This deletes the connection and its encrypted credentials.
          </li>
          <li>
            To revoke an AI assistant, remove it under <strong>Workspace Settings, MCP and AI Keys</strong>.
          </li>
          <li>
            To delete a whole workspace, or your account, open the{" "}
            <Link to="/account" className="underline" style={linkStyle}>
              Account page
            </Link>
            . Workspace deletion removes its records and stored files. Account deletion also removes your
            sign-in and memberships and deletes workspaces where you are the only owner.
          </li>
          <li>
            Without signing in, you can remove Ads Talk in Facebook under{" "}
            <strong>Settings and privacy, Settings, Apps and websites</strong> and request deletion there. Meta
            notifies us, we delete every connection your Meta account authorized, and you receive a
            confirmation code you can check on this page.
          </li>
        </ol>
      </Section>
    </LegalLayout>
  );
}
