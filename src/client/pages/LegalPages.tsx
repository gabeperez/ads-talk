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

export function PrivacyPolicyPage() {
  return (
    <LegalLayout title="Privacy Policy" updated="2026-12-01">
      <section>
        <h2 className="font-display text-xl font-medium">1. Data We Collect and Process</h2>
        <p className="mt-2" style={{ color: "var(--ink-secondary)" }}>
          Ads Talk processes account credentials (email, hashed password), workspace configuration,
          and advertising, organic social, and web analytics data that you explicitly authorize via
          OAuth, System User tokens, or CSV/email uploads (including Meta Marketing API, Instagram
          and Facebook Insights, Google Analytics 4, Google Ads, YouTube Analytics, TikTok Business
          and Display APIs, LinkedIn Marketing and Community APIs, and X Ads API).
        </p>
      </section>
      <section>
        <h2 className="font-display text-xl font-medium">2. Tenant Isolation and Security</h2>
        <p className="mt-2" style={{ color: "var(--ink-secondary)" }}>
          Every workspace is strictly isolated by workspace ID, private Cloudflare R2 key prefixes,
          dedicated Cloudflare Durable Object storage for agent conversations, and per-workspace
          AES-256-GCM envelope encryption for stored OAuth tokens and BYOK API keys. We never share
          or aggregate one customer's ad or revenue data with another customer or train foundation
          models on workspace data.
        </p>
      </section>
      <section>
        <h2 className="font-display text-xl font-medium">3. External Transmission and Analytics Disclosure</h2>
        <p className="mt-2" style={{ color: "var(--ink-secondary)" }}>
          When you connect Ads Talk to an external AI assistant (Claude, ChatGPT, or Gemini via
          OAuth 2.1 Remote MCP) or supply a BYOK API key, only the workspace metrics you explicitly
          authorize and query are transmitted to that AI provider under your agreement with them.
          Public marketing pages may transmit standard page-view and signup events to Google
          Analytics 4, Google Ads, Meta Pixel, X Pixel, and TikTok Pixel when configured by the
          instance operator.
        </p>
      </section>
      <section>
        <h2 className="font-display text-xl font-medium">4. Data Retention and Deletion</h2>
        <p className="mt-2" style={{ color: "var(--ink-secondary)" }}>
          You may revoke any platform OAuth token, MCP token, or team member at any time from
          Workspace Settings. To delete all workspace data or request Meta App data deletion, follow
          the instructions on our{" "}
          <Link to="/data-deletion" className="underline" style={{ color: "var(--brand-teal)" }}>
            Data Deletion page
          </Link>
          .
        </p>
      </section>
    </LegalLayout>
  );
}

export function TermsOfServicePage() {
  return (
    <LegalLayout title="Terms of Service" updated="2026-12-01">
      <section>
        <h2 className="font-display text-xl font-medium">1. Authorized Platform Use</h2>
        <p className="mt-2" style={{ color: "var(--ink-secondary)" }}>
          By connecting ad accounts, social profiles, or analytics properties to Ads Talk, you
          represent that you are authorized by the account owner to access reporting data and stage
          or manage campaigns in accordance with each platform's developer and advertising policies.
        </p>
      </section>
      <section>
        <h2 className="font-display text-xl font-medium">2. Human Approval of Advertising Spend</h2>
        <p className="mt-2" style={{ color: "var(--ink-secondary)" }}>
          Ads Talk enforces draft-first and PAUSED-by-default campaign staging behind workspace
          budget guardrails. You remain solely responsible for reviewing spend caps, targeting,
          creatives, and compliance before approving or activating any live advertising spend.
        </p>
      </section>
      <section>
        <h2 className="font-display text-xl font-medium">3. Self-Hosted Deployments</h2>
        <p className="mt-2" style={{ color: "var(--ink-secondary)" }}>
          When you self-host Ads Talk on your own Cloudflare account, you control all databases,
          encryption keys, and platform developer credentials for your deployment.
        </p>
      </section>
    </LegalLayout>
  );
}

export function DataDeletionPage() {
  const [params] = useSearchParams();
  const code = params.get("code");

  return (
    <LegalLayout title="Data Deletion Instructions" updated="2026-12-01">
      {code && (
        <div
          className="studio-surface p-4"
          style={{ borderColor: "var(--brand-teal)", backgroundColor: "var(--brand-teal-tint)" }}
        >
          <p className="font-semibold">Deletion Request Recorded</p>
          <p className="mt-1 font-mono-num text-xs">Confirmation code: {code}</p>
        </div>
      )}
      <section>
        <h2 className="font-display text-xl font-medium">How to Delete Your Data</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5" style={{ color: "var(--ink-secondary)" }}>
          <li>
            Sign in to Ads Talk and open <strong>Workspace Settings &rarr; Connections</strong> to
            disconnect Meta, Google, TikTok, LinkedIn, or X accounts immediately (deletes encrypted
            OAuth credentials from D1).
          </li>
          <li>
            Revoke external LLM access under <strong>Workspace Settings &rarr; MCP &amp; AI Keys</strong>.
          </li>
          <li>
            For complete account and R2 archive purge, contact the instance administrator or submit
            a deletion callback from your Meta Facebook Apps and Websites settings.
          </li>
        </ol>
      </section>
    </LegalLayout>
  );
}
