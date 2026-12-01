import {
  CheckCircle,
  CloudArrowUp,
  FilmStrip,
  Funnel,
  GitBranch,
  PlugsConnected,
  ShieldCheck,
} from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { ThemeToggle } from "../components/ThemeToggle.tsx";

const CHANNELS = [
  { group: "Paid Advertising", items: ["Meta Ads (FB & IG)", "Google Ads", "TikTok Ads", "LinkedIn Ads", "X Ads"] },
  { group: "Organic Social", items: ["Instagram Organic", "Facebook Pages", "TikTok Display", "LinkedIn Pages", "YouTube Analytics"] },
  { group: "Web, Revenue & Drops", items: ["Google Analytics 4", "CSV Upload (UTF-8 & Shift-JIS)", "Email Report Worker", "Windsor.ai Bridge"] },
];

export function LandingPage() {
  return (
    <div className="min-h-screen" style={{ backgroundColor: "var(--bg-canvas)", color: "var(--ink-primary)" }}>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:px-4 focus:py-2"
        style={{ backgroundColor: "var(--brand-teal)", color: "var(--brand-teal-ink)" }}
      >
        Skip to content
      </a>

      <header
        className="border-b"
        style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-surface)" }}
      >
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4">
          <Link to="/" className="flex items-center gap-2.5 text-lg font-semibold">
            <span
              className="inline-flex h-8 w-8 items-center justify-center rounded-md font-display text-base font-semibold"
              style={{ backgroundColor: "var(--brand-teal)", color: "var(--brand-teal-ink)" }}
              aria-hidden="true"
            >
              AT
            </span>
            <span className="font-display text-xl font-semibold">Ads Talk</span>
          </Link>

          <nav aria-label="Primary" className="flex items-center gap-3">
            <ThemeToggle />
            <Link to="/login" className="btn-secondary">
              Sign in
            </Link>
            <Link to="/signup" className="btn-primary">
              Create Workspace
            </Link>
          </nav>
        </div>
      </header>

      <main id="main-content">
        {/* Asymmetric Hero: Editorial statement on left, real architectural proofing sheet on right */}
        <section className="mx-auto max-w-6xl px-5 py-14 md:py-20">
          <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <h1
                className="font-display font-medium leading-tight"
                style={{ fontSize: "clamp(2.1rem, 1.5rem + 2.4vw, 3.4rem)" }}
              >
                Cross-channel ad clarity and safe campaign launches, using the AI you already pay for.
              </h1>
              <p
                className="mt-5 max-w-xl text-base leading-relaxed md:text-lg"
                style={{ color: "var(--ink-secondary)" }}
              >
                Ads Talk unifies paid ads, organic social, GA4, and CSV/email sales reports inside
                isolated client workspaces. Inspect creative performance side by side, compose live
                dashboards on demand, and connect Claude, ChatGPT, or Gemini via workspace-pinned
                OAuth 2.1 MCP with human-approved campaign launches.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link to="/signup" className="btn-primary">
                  Create Free Workspace
                </Link>
                <a href="#self-host" className="btn-secondary">
                  Self-Host on Cloudflare
                </a>
              </div>

              <dl className="mt-10 grid grid-cols-1 gap-4 border-t pt-6 sm:grid-cols-3" style={{ borderColor: "var(--border-subtle)" }}>
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ink-secondary)" }}>
                    Data Layer
                  </dt>
                  <dd className="mt-1 font-mono-num text-sm font-medium">
                    11+ channels + CSV/Email
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ink-secondary)" }}>
                    LLM Surface
                  </dt>
                  <dd className="mt-1 font-mono-num text-sm font-medium">
                    OAuth 2.1 Remote MCP + BYOK
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ink-secondary)" }}>
                    Spend Safety
                  </dt>
                  <dd className="mt-1 font-mono-num text-sm font-medium">
                    PAUSED-first + Human Approval
                  </dd>
                </div>
              </dl>
            </div>

            {/* Proofing Sheet Architectural Diagram Card (honestly labeled as workflow schematic) */}
            <aside className="studio-surface p-6 lg:col-span-5" aria-label="Execution architecture summary">
              <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: "var(--border-subtle)" }}>
                <span className="font-display text-base font-medium">How a campaign moves safely</span>
                <span className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                  2-STEP GATE
                </span>
              </div>
              <ol className="mt-4 space-y-4 text-sm">
                <li className="flex gap-3">
                  <span
                    className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded font-mono-num text-xs font-semibold"
                    style={{ backgroundColor: "var(--brand-teal-tint)", color: "var(--brand-teal)" }}
                  >
                    1
                  </span>
                  <div>
                    <p className="font-semibold">Normalized warehouse reads</p>
                    <p style={{ color: "var(--ink-secondary)" }}>
                      Cloudflare D1 and private R2 store hourly syncs, thumbnails, and verified metric definitions.
                    </p>
                  </div>
                </li>
                <li className="flex gap-3">
                  <span
                    className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded font-mono-num text-xs font-semibold"
                    style={{ backgroundColor: "var(--brand-teal-tint)", color: "var(--brand-teal)" }}
                  >
                    2
                  </span>
                  <div>
                    <p className="font-semibold">Your LLM drafts against guardrails</p>
                    <p style={{ color: "var(--ink-secondary)" }}>
                      Claude, ChatGPT, or Gemini calls <code className="font-mono-num">draft_campaign</code>; budget ceilings and UTM rules run automatically.
                    </p>
                  </div>
                </li>
                <li className="flex gap-3">
                  <span
                    className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded font-mono-num text-xs font-semibold"
                    style={{ backgroundColor: "var(--accent-orange-tint)", color: "var(--accent-orange)" }}
                  >
                    3
                  </span>
                  <div>
                    <p className="font-semibold">Human approves into PAUSED state</p>
                    <p style={{ color: "var(--ink-secondary)" }}>
                      You inspect exact 7-day spend exposure in the Approval Queue, stage PAUSED, then confirm activation.
                    </p>
                  </div>
                </li>
              </ol>
            </aside>
          </div>
        </section>

        {/* Varied Composition 2: Full-width sunken channel ledger */}
        <section className="border-y py-14" style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-sunken)" }}>
          <div className="mx-auto max-w-6xl px-5">
            <div className="max-w-2xl">
              <h2 className="font-display text-2xl font-medium md:text-3xl">
                Every paid, organic, and offline signal in one schema
              </h2>
              <p className="mt-2 text-sm md:text-base" style={{ color: "var(--ink-secondary)" }}>
                Connect APIs via OAuth, Agency System User tokens, TikTok official PKCE MCP, or forward daily CSV reports (UTF-8 and Japanese Shift-JIS) to a rotatable workspace email address.
              </p>
            </div>
            <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-3">
              {CHANNELS.map((col) => (
                <div key={col.group} className="studio-surface p-5">
                  <h3 className="font-display text-lg font-medium">{col.group}</h3>
                  <ul className="mt-3 space-y-2 text-sm">
                    {col.items.map((item) => (
                      <li key={item} className="flex items-center gap-2">
                        <CheckCircle size={16} style={{ color: "var(--brand-teal)" }} aria-hidden="true" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Varied Composition 3: Editorial 2-column capability breakdown (no identical card grid) */}
        <section className="mx-auto max-w-6xl px-5 py-16">
          <div className="grid grid-cols-1 gap-10 md:grid-cols-2">
            <div className="space-y-8">
              <div className="flex gap-4">
                <FilmStrip size={28} style={{ color: "var(--brand-teal)" }} className="shrink-0" aria-hidden="true" />
                <div>
                  <h3 className="font-display text-xl font-medium">Paid + Organic creative proofing</h3>
                  <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
                    Thumbnails mirror to private Cloudflare R2 so CDN links never expire. Group reused creatives by content hash, tag hooks and formats with Gemini Flash, spot 3-day fatigue, and turn top organic posts into paid drafts.
                  </p>
                </div>
              </div>
              <div className="flex gap-4">
                <Funnel size={28} style={{ color: "var(--brand-teal)" }} className="shrink-0" aria-hidden="true" />
                <div>
                  <h3 className="font-display text-xl font-medium">Zero-hallucination dynamic dashboards</h3>
                  <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
                    Ask for a Q4 Meta vs. TikTok creative view and receive a saved, shareable dashboard backed by verified semantic queries. Every chart exposes its exact query and attribution window.
                  </p>
                </div>
              </div>
            </div>

            <div className="space-y-8">
              <div className="flex gap-4">
                <PlugsConnected size={28} style={{ color: "var(--accent-orange)" }} className="shrink-0" aria-hidden="true" />
                <div>
                  <h3 className="font-display text-xl font-medium">Bring your existing AI subscriptions</h3>
                  <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
                    Connect Ads Talk as a Remote MCP server in Claude, ChatGPT, or Gemini CLI. OAuth 2.1 consent pins each connection to the exact workspaces and read/draft scope you choose.
                  </p>
                </div>
              </div>
              <div className="flex gap-4">
                <ShieldCheck size={28} style={{ color: "var(--accent-orange)" }} className="shrink-0" aria-hidden="true" />
                <div>
                  <h3 className="font-display text-xl font-medium">Isolated client workspaces & team invites</h3>
                  <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
                    Label workspaces by client, market, or retainer. Each workspace gets its own AES-256-GCM encryption key, Durable Object agent memory, R2 prefix, and role-scoped team invitations.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Self-Host on Cloudflare section */}
        <section id="self-host" className="mx-auto max-w-6xl px-5 pb-16">
          <div className="studio-surface p-7 md:p-10">
            <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12">
              <div className="lg:col-span-7">
                <h2 className="font-display text-2xl font-medium md:text-3xl">
                  Run hosted or self-host on your own Cloudflare account
                </h2>
                <p className="mt-3 text-sm leading-relaxed md:text-base" style={{ color: "var(--ink-secondary)" }}>
                  Ads Talk deploys straight from GitHub using Cloudflare Workers Builds, D1, R2, Durable Objects, and Email Workers. Toggle public signups on for SaaS mode, or lock your instance to invite-only for your agency team and clients.
                </p>
                <div className="mt-6 flex flex-wrap gap-3">
                  <Link to="/signup" className="btn-teal">
                    <CloudArrowUp size={18} aria-hidden="true" />
                    Launch Your Workspace
                  </Link>
                  <Link to="/login" className="btn-secondary">
                    <GitBranch size={18} aria-hidden="true" />
                    Sign In to Existing Instance
                  </Link>
                </div>
              </div>
              <div className="studio-sunken p-4 font-mono-num text-xs leading-6 lg:col-span-5">
                <p style={{ color: "var(--ink-secondary)" }}># Deploy your own instance on Cloudflare</p>
                <p>git clone https://github.com/your-org/ads-talk</p>
                <p>cd ads-talk &amp;&amp; npm install</p>
                <p>cf d1 create ads-talk-db</p>
                <p>cf r2 bucket create ads-talk-storage</p>
                <p>cf deploy</p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t py-8" style={{ borderColor: "var(--border-subtle)" }}>
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-5 text-sm sm:flex-row sm:items-center" style={{ color: "var(--ink-secondary)" }}>
          <p className="font-display font-medium" style={{ color: "var(--ink-primary)" }}>
            Ads Talk
          </p>
          <nav aria-label="Legal" className="flex flex-wrap gap-5">
            <Link to="/privacy" className="underline-offset-4 hover:underline">
              Privacy Policy
            </Link>
            <Link to="/terms" className="underline-offset-4 hover:underline">
              Terms of Service
            </Link>
            <Link to="/data-deletion" className="underline-offset-4 hover:underline">
              Data Deletion
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
