# Ads Talk

Cross-channel marketing reporting, creative performance, dashboards, and approval-gated Meta campaign launches, built on Cloudflare Workers, D1, R2, Workflows, Durable Objects, Email Service, and Rate Limiting.

- **Bring your own AI:** connect Claude, ChatGPT, or Gemini to the remote MCP server at `/mcp` (OAuth 2.1 with PKCE, dynamic client registration, rotating refresh tokens). Each connection is pinned to the workspaces you pick and is read-only or draft-only. The AI never spends money: a person approves every launch in the app.
- **One warehouse for every channel:** hourly syncs run as one Cloudflare Workflow per connection, with retries. Re-syncs and CSV re-uploads update rows in place. Money is converted to the workspace currency at each day's rate, and the platform's original figures are kept.
- **Multi-tenant:** workspaces with roles (owner, admin, editor, viewer), per-workspace AES-256-GCM encryption for every platform token, private R2 media, and a test suite for cross-workspace isolation.

## Channel status

| Channel | Data | Campaign launch |
|---|---|---|
| Meta Ads | Live API sync (ad level, daily, placement/age/gender/country breakdowns; 365-day backfill on connect, async report jobs for large accounts) | Yes: created paused, activated in a second step |
| Facebook Pages | Live API sync (per post, lifetime totals) | No |
| Instagram | Live API sync once the Instagram scopes are enabled (see Meta setup) | No |
| Google Ads | Live API sync (ad level, daily, age/gender/country) | Draft only |
| TikTok Ads | Live API sync (ad level, daily, age/gender/country) | Draft only |
| LinkedIn Ads | Live API sync (creative level, daily) | Draft only |
| YouTube | Live API sync (recent videos, lifetime totals) | No |
| GA4 | Live API sync (sessions, key events, revenue by channel group) | No |
| Windsor.ai | Live sync through your Windsor key | No |
| X Ads, TikTok organic, LinkedIn Pages | CSV upload or email drop | No |

## Cloudflare services used

| Service | Used for |
|---|---|
| Workers + static assets | API, MCP server, React app |
| D1 | All app data (`migrations/`) |
| R2 | Raw API payloads, creative thumbnails, uploads (private, per-workspace prefix) |
| Workflows (`SyncWorkflow`) | One durable sync per connection, one retried step per 31-day chunk (a 365-day backfill is ~12 steps) |
| Cron triggers | Hourly sync dispatch (28-day re-pull at 18:00 UTC), daily fatigue alerts |
| Durable Objects (`WorkspaceAgent`) | Per-workspace copilot history and alerts |
| Email Service (`EMAIL`) | Verification, password reset, invites |
| Email Workers | Inbound CSV report drop (`ingest+<token>@<INGEST_EMAIL_DOMAIN>`) |
| Rate Limiting | Login, signup, account email, OAuth, MCP, share links |
| Turnstile | Signup, and login after repeated failures |

Exchange rates come from Frankfurter (`api.frankfurter.dev`, no key). Everything else runs on Cloudflare.

## Local development

```bash
npm install
cp .env.example .dev.vars   # fill MASTER_KEK_V1 and SESSION_SECRET at least
npm run dev                 # Vite + local Workers runtime; migrations apply on first request
```

## Deploy

1. Create resources (first time only):
   ```bash
   cf d1 create ads-talk-db
   cf r2 bucket create ads-talk-storage
   cf d1 migrations apply ads-talk-db --remote
   ```
   The Worker also applies any missing migration on start and records it for the CLI, so either path is safe.
2. Set secrets:
   ```bash
   npx wrangler secret put MASTER_KEK_V1 --name ads-talk     # openssl rand -base64 32
   npx wrangler secret put SESSION_SECRET --name ads-talk
   npx wrangler secret put TURNSTILE_SECRET_KEY --name ads-talk
   npx wrangler secret put META_APP_SECRET --name ads-talk
   npx wrangler secret put GOOGLE_CLIENT_SECRET --name ads-talk
   npx wrangler secret put TIKTOK_APP_SECRET --name ads-talk
   npx wrangler secret put LINKEDIN_CLIENT_SECRET --name ads-talk
   ```
   The public IDs (`META_APP_ID`, `GOOGLE_CLIENT_ID`, `TIKTOK_APP_ID`, `LINKEDIN_CLIENT_ID`, `TURNSTILE_SITE_KEY`) can be vars or secrets.
3. Build-time env: `EMAIL_FROM` (for example `Ads Talk <noreply@yourdomain>`; the domain must be onboarded in Email Service) and the `VITE_*` tracking IDs in `.env.example`.
4. `npm run deploy`.

### Platform app setup

Callback URLs are shown in Settings > Connections.

- **Meta:** App Review for `ads_management`, `ads_read`, `business_management`, `pages_read_engagement`, `pages_show_list`, plus Business Verification. Data deletion callback: `/api/legal/meta-data-deletion`. Deauthorize callback: `/api/legal/meta-deauthorize`.
  - Optional scopes are off by default, because Meta rejects the whole login with "Invalid Scopes" when the app lacks the matching use case. After adding the use case in the Meta app dashboard, list them in `META_OPTIONAL_SCOPES` (comma-separated): `instagram_basic,instagram_manage_insights` for Instagram sync, `pages_manage_ads` if Meta asks for it when launching ads as a Page.
- **Google:** OAuth consent screen verification (Analytics, YouTube, and Google Ads scopes), and Google Ads API access of Explorer or Basic for the Cloud project.
- **TikTok:** Marketing API developer app with ad account management and reporting permissions.
- **LinkedIn:** Advertising API access with `r_ads` and `r_ads_reporting`.

## Verification

```bash
npm run typecheck
npm run test
npm run build
```
