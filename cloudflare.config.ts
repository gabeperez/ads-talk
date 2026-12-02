import { bindings, defineConfig, exports, triggers } from "cf/config";

// "Ads Talk <noreply@example.com>" or a bare address; the binding allowlist takes the bare address.
const EMAIL_FROM_ADDRESS = (process.env.EMAIL_FROM || "").match(/<([^>]+)>/)?.[1] || process.env.EMAIL_FROM || "";

export default defineConfig({
  worker: {
    name: "ads-talk",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./src/worker/index.ts",
    domains: ["ads.gabe.social", "www.ads.gabe.social"],
    previewUrls: true,
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*", "/mcp*", "/.well-known/*", "/oauth/*", "/share/*"],
    },
    triggers: [
      triggers.scheduled({ schedule: "0 * * * *" }), // Hourly connector sync (deep 28-day pass at 18:00 UTC)
      triggers.scheduled({ schedule: "0 8 * * *" }), // Daily fatigue alerts
    ],
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({
        name: "ads-talk-db",
        id: process.env.CLOUDFLARE_D1_ID || "9c0f1f0b-10fe-46a1-bfff-429d4cc34d31",
      }),
      STORAGE: bindings.r2({
        name: "ads-talk-storage",
      }),
      SYNC_WORKFLOW: bindings.workflow({
        name: "ads-talk-sync",
        worker: "ads-talk",
        exportName: "SyncWorkflow",
      }),
      WORKSPACE_AGENT: bindings.durableObject({
        worker: "ads-talk",
        exportName: "WorkspaceAgent",
      }),
      APP_MODE: bindings.text("self_hosted"),
      ALLOW_PUBLIC_SIGNUP: bindings.text("true"),
      APP_BASE_URL: bindings.text("https://ads.gabe.social"),
      INGEST_EMAIL_DOMAIN: bindings.text("ingest.gabe.social"),
      MASTER_KEK_VERSION: bindings.text("v1"),
      MASTER_KEK_V1: bindings.secret(),
      SESSION_SECRET: bindings.secret(),
      // Declared secrets are required at deploy. TikTok, LinkedIn and Turnstile keys stay
      // undeclared so a deploy works before those apps are approved.
      GOOGLE_CLIENT_ID: bindings.secret(),
      GOOGLE_CLIENT_SECRET: bindings.secret(),
      META_APP_ID: bindings.secret(),
      META_APP_SECRET: bindings.secret(),
      // Comma list from instagram_basic, instagram_manage_insights, pages_manage_ads. Add each
      // only after the matching use case is enabled on the Meta app.
      META_OPTIONAL_SCOPES: bindings.text(process.env.META_OPTIONAL_SCOPES || ""),
      // Transactional email via Cloudflare Email Service. The sender domain must be onboarded
      // (Compute > Email Service > Email Sending). Mail is skipped while EMAIL_FROM is empty.
      EMAIL: bindings.sendEmail(
        EMAIL_FROM_ADDRESS ? { allowedSenderAddresses: [EMAIL_FROM_ADDRESS] } : {},
      ),
      EMAIL_FROM: bindings.text(process.env.EMAIL_FROM || ""),
      // Rate limiters. Namespace IDs must be unique within the Cloudflare account.
      RL_LOGIN_IP: bindings.rateLimit({ namespace: "7301", simple: { limit: 10, period: 60 } }),
      RL_LOGIN_EMAIL: bindings.rateLimit({ namespace: "7302", simple: { limit: 5, period: 60 } }),
      RL_SIGNUP: bindings.rateLimit({ namespace: "7303", simple: { limit: 5, period: 60 } }),
      RL_ACCOUNT_EMAIL: bindings.rateLimit({ namespace: "7304", simple: { limit: 3, period: 60 } }),
      RL_OAUTH: bindings.rateLimit({ namespace: "7305", simple: { limit: 30, period: 60 } }),
      RL_MCP: bindings.rateLimit({ namespace: "7306", simple: { limit: 120, period: 60 } }),
      RL_SHARE: bindings.rateLimit({ namespace: "7307", simple: { limit: 10, period: 60 } }),
    },
    exports: {
      WorkspaceAgent: exports.durableObject({
        storage: "sqlite",
      }),
      SyncWorkflow: exports.workflow({
        name: "ads-talk-sync",
        concurrency: { limit: 10 },
      }),
    },
  },
});
