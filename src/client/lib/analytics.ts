// Central site analytics & ad pixels configuration.
// IDs are sourced strictly from environment variables (never hardcoded or fabricated).
// Fires page views on SPA route transitions and real conversion events on signup.

const TRACKING_CONFIG = {
  ga4Id: import.meta.env.VITE_GA4_MEASUREMENT_ID || "",
  googleAdsId: import.meta.env.VITE_GOOGLE_ADS_ID || "",
  metaPixelId: import.meta.env.VITE_META_PIXEL_ID || "",
  xPixelId: import.meta.env.VITE_X_PIXEL_ID || "",
  tiktokPixelId: import.meta.env.VITE_TIKTOK_PIXEL_ID || "",
};

let initialized = false;

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    fbq?: (...args: unknown[]) => void;
    twq?: (...args: unknown[]) => void;
    ttq?: { page?: () => void; track?: (event: string, data?: Record<string, unknown>) => void };
  }
}

function appendAsyncScript(src: string) {
  const s = document.createElement("script");
  s.async = true;
  s.src = src;
  document.head.appendChild(s);
}

export function initSiteTracking(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  // 1. GA4 + Google Ads via shared gtag.js
  const primaryGtag = TRACKING_CONFIG.ga4Id || TRACKING_CONFIG.googleAdsId;
  if (primaryGtag) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag(...args: unknown[]) {
      window.dataLayer?.push(args);
    };
    window.gtag("js", new Date());
    if (TRACKING_CONFIG.ga4Id) window.gtag("config", TRACKING_CONFIG.ga4Id, { send_page_view: false });
    if (TRACKING_CONFIG.googleAdsId) window.gtag("config", TRACKING_CONFIG.googleAdsId);
    appendAsyncScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(primaryGtag)}`);
  }

  // 2. Meta Pixel
  if (TRACKING_CONFIG.metaPixelId) {
    appendAsyncScript("https://connect.facebook.net/en_US/fbevents.js");
  }

  // 3. X Pixel
  if (TRACKING_CONFIG.xPixelId) {
    appendAsyncScript("https://static.ads-twitter.com/uwt.js");
  }

  // 4. TikTok Pixel
  if (TRACKING_CONFIG.tiktokPixelId) {
    appendAsyncScript(
      `https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(TRACKING_CONFIG.tiktokPixelId)}`,
    );
  }
}

export function trackPageView(path: string): void {
  if (typeof window === "undefined") return;
  if (TRACKING_CONFIG.ga4Id && window.gtag) {
    window.gtag("event", "page_view", { page_path: path });
  }
  if (TRACKING_CONFIG.metaPixelId && window.fbq) {
    window.fbq("track", "PageView");
  }
  if (TRACKING_CONFIG.xPixelId && window.twq) {
    window.twq("event", "tw-pageview", { page_path: path });
  }
  if (TRACKING_CONFIG.tiktokPixelId && window.ttq?.page) {
    window.ttq.page();
  }
}

export function trackSignupConversion(): void {
  if (typeof window === "undefined") return;
  if (TRACKING_CONFIG.ga4Id && window.gtag) {
    window.gtag("event", "sign_up", { method: "email" });
  }
  if (TRACKING_CONFIG.metaPixelId && window.fbq) {
    window.fbq("track", "CompleteRegistration");
  }
  if (TRACKING_CONFIG.tiktokPixelId && window.ttq?.track) {
    window.ttq.track("CompleteRegistration");
  }
}

export function getConfiguredTrackingStatus() {
  return {
    ga4: Boolean(TRACKING_CONFIG.ga4Id),
    googleAds: Boolean(TRACKING_CONFIG.googleAdsId),
    metaPixel: Boolean(TRACKING_CONFIG.metaPixelId),
    xPixel: Boolean(TRACKING_CONFIG.xPixelId),
    tiktokPixel: Boolean(TRACKING_CONFIG.tiktokPixelId),
  };
}
