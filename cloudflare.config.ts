import { bindings, defineConfig, exports, triggers } from "cf/config";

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
      triggers.scheduled({ schedule: "0 * * * *" }), // Hourly connector sync & fatigue check
      triggers.scheduled({ schedule: "0 8 * * *" }), // 8am Morning Brief digest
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
      GOOGLE_CLIENT_ID: bindings.secret(),
      GOOGLE_CLIENT_SECRET: bindings.secret(),
      META_APP_ID: bindings.secret(),
      META_APP_SECRET: bindings.secret(),
    },
    exports: {
      WorkspaceAgent: exports.durableObject({
        storage: "sqlite",
      }),
    },
  },
});
