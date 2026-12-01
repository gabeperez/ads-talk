import {
  CheckCircle,
  CloudArrowUp,
  FilmStrip,
  Funnel,
  GitBranch,
  Pause,
  Play,
  PlugsConnected,
  ShieldCheck,
} from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ThemeToggle } from "../components/ThemeToggle.tsx";

// "CSV" marks channels that import from report exports until their API access is live.
const CHANNELS = [
  { group: "Paid Advertising", items: ["Meta Ads (FB & IG)", "Google Ads", "TikTok Ads", "LinkedIn Ads", "X Ads (CSV)"] },
  { group: "Organic Social", items: ["Instagram", "Facebook Pages", "YouTube", "TikTok organic (CSV)", "LinkedIn Pages (CSV)"] },
  { group: "Web, Revenue & Drops", items: ["Google Analytics 4", "CSV Upload (UTF-8 & Shift-JIS)", "Email Report Worker", "Windsor.ai Bridge"] },
];

export function LandingPage() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    // Respect prefers-reduced-motion: only autoplay muted video when user allows motion.
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduced && videoRef.current) {
      videoRef.current
        .play()
        .then(() => setPlaying(true))
        .catch(() => setPlaying(false));
    }
  }, []);

  const togglePlay = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().then(() => setPlaying(true)).catch(() => {});
    } else {
      vid.pause();
      setPlaying(false);
    }
  };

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
        {/* Visual-First Editorial Hero + Remotion Motion Walkthrough */}
        <section className="mx-auto max-w-6xl px-5 py-12 md:py-16">
          <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12">
            <div className="lg:col-span-6">
              <h1
                className="font-display font-medium leading-tight"
                style={{ fontSize: "clamp(2.1rem, 1.5rem + 2.2vw, 3.25rem)" }}
              >
                Cross-channel ad clarity and safe campaign launches, using the AI you already pay for.
              </h1>
              <p
                className="mt-5 max-w-xl text-base leading-relaxed md:text-lg"
                style={{ color: "var(--ink-secondary)" }}
              >
                Ads Talk unifies paid ads, organic social, GA4, and CSV/email sales reports inside
                isolated client workspaces. Proof visual creatives side by side, compose live
                dashboards on demand, and connect Claude, ChatGPT, or Gemini via workspace-pinned
                OAuth 2.1 MCP with human-approved launches.
              </p>

              <div className="mt-7 flex flex-wrap items-center gap-3">
                <Link to="/signup" className="btn-primary">
                  Create Free Workspace
                </Link>
                <a href="#self-host" className="btn-secondary">
                  Self-Host on Cloudflare
                </a>
              </div>

              <dl
                className="mt-9 grid grid-cols-1 gap-4 border-t pt-6 sm:grid-cols-3"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ink-secondary)" }}>
                    Data Layer
                  </dt>
                  <dd className="mt-1 font-mono-num text-sm font-medium">
                    9 live APIs + CSV/Email
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ink-secondary)" }}>
                    LLM Surface
                  </dt>
                  <dd className="mt-1 font-mono-num text-sm font-medium">
                    OAuth 2.1 Remote MCP
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ink-secondary)" }}>
                    Spend Safety
                  </dt>
                  <dd className="mt-1 font-mono-num text-sm font-medium">
                    PAUSED-first Approval
                  </dd>
                </div>
              </dl>
            </div>

            {/* Remotion-Rendered Walkthrough Video Showcase */}
            <figure className="studio-surface overflow-hidden lg:col-span-6">
              <div className="aspect-video w-full" style={{ backgroundColor: "var(--bg-sunken)" }}>
                <video
                  ref={videoRef}
                  src="/media/ads-talk-walkthrough.mp4"
                  poster="/media/ads-talk-poster.png"
                  width={1280}
                  height={720}
                  muted
                  loop
                  playsInline
                  preload="metadata"
                  className="h-full w-full object-cover"
                  aria-label="Ads Talk 12-second workflow walkthrough showing creative proofing, dynamic MCP dashboards, and 2-step PAUSED campaign approval"
                />
              </div>
              <figcaption
                className="flex items-center justify-between gap-3 border-t px-4 py-2.5"
                style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-surface)" }}
              >
                <span className="font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
                  WORKFLOW REEL · 12S STUDIO WALKTHROUGH
                </span>
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={playing ? "Pause workflow video" : "Play workflow video"}
                  className="btn-secondary min-h-[44px] px-3 py-1.5 text-xs"
                >
                  {playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                  {playing ? "Pause" : "Play"}
                </button>
              </figcaption>
            </figure>
          </div>
        </section>

        {/* Visual Editorial Feature Band: Sunlit Proofing Table & Darkroom Desk Photography */}
        <section
          className="border-y py-16"
          style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-sunken)" }}
        >
          <div className="mx-auto max-w-6xl space-y-12 px-5">
            <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12">
              <div className="overflow-hidden rounded-xl border lg:col-span-7" style={{ borderColor: "var(--border-subtle)" }}>
                <img
                  src="/media/studio-proofing-table.jpg"
                  alt="Sunlit creative agency proofing table with photographic prints, deep teal and terracotta color swatches, brass ruler, and medium-format camera lens"
                  width={1376}
                  height={768}
                  fetchPriority="high"
                  className="aspect-video w-full object-cover"
                />
              </div>
              <div className="space-y-5 lg:col-span-5">
                <div className="flex gap-3">
                  <FilmStrip size={26} style={{ color: "var(--brand-teal)" }} className="shrink-0" aria-hidden="true" />
                  <div>
                    <h2 className="font-display text-2xl font-medium">
                      Proof paid and organic creatives side by side
                    </h2>
                    <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
                      Upload ad images and MP4/WebM videos directly into private Cloudflare R2 or
                      mirror thumbnails automatically during sync. Group identical assets across
                      channels by content hash, auto-tag hooks and formats with Gemini Flash, and
                      promote winning organic posts into paid drafts.
                    </p>
                  </div>
                </div>
                <div className="flex gap-3">
                  <Funnel size={26} style={{ color: "var(--accent-orange)" }} className="shrink-0" aria-hidden="true" />
                  <div>
                    <h3 className="font-display text-lg font-medium">Numbers from verified queries</h3>
                    <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
                      Every ROAS, MER, CPA, and Hook Rate widget compiles against verified SQL
                      definitions with explicit attribution windows and an Inspect Query toggle.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12">
              <div className="order-2 space-y-5 lg:order-1 lg:col-span-5">
                <div className="flex gap-3">
                  <PlugsConnected size={26} style={{ color: "var(--brand-teal)" }} className="shrink-0" aria-hidden="true" />
                  <div>
                    <h2 className="font-display text-2xl font-medium">
                      Bring Claude, ChatGPT, or Gemini via Remote MCP
                    </h2>
                    <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
                      Skip paying double for closed AI wrappers. Connect Ads Talk once via OAuth 2.1
                      with workspace-pinned consent so your existing subscription can run audits,
                      build saved dashboards, and draft guarded campaigns.
                    </p>
                  </div>
                </div>
                <div className="flex gap-3">
                  <ShieldCheck size={26} style={{ color: "var(--accent-orange)" }} className="shrink-0" aria-hidden="true" />
                  <div>
                    <h3 className="font-display text-lg font-medium">Isolated workspaces &amp; team invites</h3>
                    <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
                      Label workspaces per client or market. Every workspace gets its own
                      AES-256-GCM encryption key, Durable Object agent memory, R2 prefix, and
                      role-scoped team invitations.
                    </p>
                  </div>
                </div>
              </div>
              <div className="order-1 overflow-hidden rounded-xl border lg:order-2 lg:col-span-7" style={{ borderColor: "var(--border-subtle)" }}>
                <img
                  src="/media/studio-darkroom-monitor.jpg"
                  alt="Warm minimalist creative studio desk at dusk with brass lamp and matte monitor showing teal and terracotta architectural moodboard blocks"
                  width={1376}
                  height={768}
                  loading="lazy"
                  className="aspect-video w-full object-cover"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Channel Ledger */}
        <section className="mx-auto max-w-6xl px-5 py-16">
          <div className="max-w-2xl">
            <h2 className="font-display text-2xl font-medium md:text-3xl">
              Every paid, organic, and offline signal in one schema
            </h2>
            <p className="mt-2 text-sm md:text-base" style={{ color: "var(--ink-secondary)" }}>
              Sign in with each platform, use an agency System User token, or forward daily CSV reports (UTF-8 and Japanese Shift-JIS) to a rotatable workspace email address.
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
                <p>git clone https://github.com/gabeperez/ads-talk</p>
                <p>cd ads-talk &amp;&amp; npm install</p>
                <p>cf d1 create --name ads-talk-db</p>
                <p>cf r2 buckets create --name ads-talk-storage</p>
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
