# Ads Talk

Cross-channel marketing intelligence, visual creative proofing, dynamic dashboards, and approval-gated campaign launches built natively for **Cloudflare Workers**, **D1**, **R2**, **Durable Objects**, and **Email Workers**.

- **Dual-Surface LLM Control:** Connect your existing **Claude**, **ChatGPT**, or **Gemini** subscription via our workspace-pinned **OAuth 2.1 Remote MCP Server** (`/mcp`), plus optional BYOK API keys via Cloudflare AI Gateway for background creative tagging and in-app chat.
- **All 11+ Channels + Universal Drop:** Meta Ads, Google Ads, TikTok Ads (Official PKCE MCP + API), LinkedIn Ads, X Ads, IG/FB/TikTok/LinkedIn/YouTube Organic, GA4, Windsor.ai bridge, plus UTF-8 / Japanese Shift-JIS CSV uploads and Cloudflare Email Worker drops (`ingest+<token>@ingest.<domain>`).
- **Multi-Tenant Security:** Unlimited Labeled Workspaces, scoped Team Member Invites (`Owner`, `Admin`, `Editor`, `Viewer`), structural `WorkspaceDB` query isolation, per-workspace AES-256-GCM envelope encryption, private R2 media proxying, physically isolated per-workspace Durable Objects, and a CI Cross-Tenant Security Test Suite.

## Local Development

```bash
npm install
cp .env.example .dev.vars
# Apply local D1 migration
npm run db:migrate:local
# Start Vite + Cloudflare Workers dev server
npm run dev
```

## Self-Host on Cloudflare (`ads.gabe.social` or your domain)

1. Push this repo to GitHub and connect it to **Cloudflare Workers Builds** (or run `cf deploy` locally).
2. Create the D1 database and private R2 bucket:
   ```bash
   cf d1 create ads-talk-db
   cf r2 bucket create ads-talk-storage
   cf d1 migrations apply ads-talk-db
   ```
3. Set required secrets (`MASTER_KEK_V1`, `SESSION_SECRET`, plus any OAuth app secrets and optional `TURNSTILE_SECRET_KEY`):
   ```bash
   npx wrangler secret put MASTER_KEK_V1 --name ads-talk
   npx wrangler secret put SESSION_SECRET --name ads-talk
   ```
4. Toggle `APP_MODE=self_hosted` and `ALLOW_PUBLIC_SIGNUP=false` (invite-only agency mode) or `true` (public self-serve) in `cloudflare.config.ts`.

## Verification Commands

```bash
npm run typecheck
npm run test
npm run build
```
