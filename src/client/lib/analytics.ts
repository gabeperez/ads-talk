// Central site analytics & ad pixels configuration for Ads Talk.
// IDs are sourced strictly from environment variables (never hardcoded or fabricated).
// Initializes official async queues for GA4, Google Ads, Meta, X, and TikTok,
// fires page views on every SPA route transition, and fires conversion events on signup.

export const TRACKING_CONFIG = {
  ga4Id: (import.meta.env.VITE_GA4_MEASUREMENT_ID || "").trim(),
  googleAdsId: (import.meta.env.VITE_GOOGLE_ADS_ID || "").trim(),
  googleAdsSignupLabel: (import.meta.env.VITE_GOOGLE_ADS_SIGNUP_LABEL || "").trim(),
  metaPixelId: (import.meta.env.VITE_META_PIXEL_ID || "").trim(),
  xPixelId: (import.meta.env.VITE_X_PIXEL_ID || "").trim(),
  xSignupEventId: (import.meta.env.VITE_X_SIGNUP_EVENT_ID || "").trim(),
  tiktokPixelId: (import.meta.env.VITE_TIKTOK_PIXEL_ID || "").trim(),
};

let initialized = false;
let xInitialConfigFired = false;

interface FbqFunc {
  (...args: unknown[]): void;
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[][];
  push: FbqFunc;
  loaded: boolean;
  version: string;
}

interface TwqFunc {
  (...args: unknown[]): void;
  exe?: (...args: unknown[]) => void;
  queue: unknown[][];
  version: string;
}

interface TtqQueue extends Array<unknown> {
  methods?: string[];
  setAndDefer?: (obj: TtqQueue, method: string) => void;
  load?: (id: string) => void;
  page?: () => void;
  track?: (event: string, data?: Record<string, unknown>) => void;
  _i?: Record<string, unknown[] & { _u?: string }>;
  _t?: Record<string, number>;
  _o?: Record<string, Record<string, unknown>>;
}

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    fbq?: FbqFunc;
    _fbq?: FbqFunc;
    twq?: TwqFunc;
    TiktokAnalyticsObject?: string;
    ttq?: TtqQueue;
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

  // 1. Google Analytics 4 + Google Ads via shared gtag.js
  // Uses `arguments` directly because gtag.js inspects Arguments objects in dataLayer.
  const primaryGtag = TRACKING_CONFIG.ga4Id || TRACKING_CONFIG.googleAdsId;
  if (primaryGtag) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer?.push(arguments);
    };
    window.gtag("js", new Date());
    if (TRACKING_CONFIG.ga4Id) {
      window.gtag("config", TRACKING_CONFIG.ga4Id, { send_page_view: false });
    }
    if (TRACKING_CONFIG.googleAdsId) {
      window.gtag("config", TRACKING_CONFIG.googleAdsId);
    }
    appendAsyncScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(primaryGtag)}`);
  }

  // 2. Meta Pixel (official fbq queue stub + init)
  if (TRACKING_CONFIG.metaPixelId && !window.fbq) {
    const fbq: FbqFunc = Object.assign(
      function fbqDispatch(...args: unknown[]) {
        if (fbq.callMethod) {
          fbq.callMethod(...args);
        } else {
          fbq.queue.push(args);
        }
      },
      {
        queue: [] as unknown[][],
        loaded: true,
        version: "2.0",
      },
    ) as FbqFunc;
    fbq.push = fbq;
    window.fbq = fbq;
    if (!window._fbq) window._fbq = fbq;
    appendAsyncScript("https://connect.facebook.net/en_US/fbevents.js");
    window.fbq("init", TRACKING_CONFIG.metaPixelId);
  }

  // 3. X Pixel (official twq queue stub + config)
  if (TRACKING_CONFIG.xPixelId && !window.twq) {
    const twq: TwqFunc = Object.assign(
      function twqDispatch(...args: unknown[]) {
        if (twq.exe) {
          twq.exe(...args);
        } else {
          twq.queue.push(args);
        }
      },
      {
        version: "1.1",
        queue: [] as unknown[][],
      },
    );
    window.twq = twq;
    appendAsyncScript("https://static.ads-twitter.com/uwt.js");
    window.twq("config", TRACKING_CONFIG.xPixelId);
    xInitialConfigFired = true;
  }

  // 4. TikTok Pixel (official ttq deferred queue + load)
  if (TRACKING_CONFIG.tiktokPixelId && !window.ttq) {
    const libName = "ttq";
    window.TiktokAnalyticsObject = libName;
    const ttq: TtqQueue = [];
    window.ttq = ttq;
    ttq.methods = [
      "page",
      "track",
      "identify",
      "instances",
      "debug",
      "on",
      "off",
      "once",
      "ready",
      "alias",
      "group",
      "enableCookie",
      "disableCookie",
    ];
    ttq.setAndDefer = (obj: TtqQueue, method: string) => {
      (obj as unknown as Record<string, (...args: unknown[]) => void>)[method] = (...args: unknown[]) => {
        obj.push([method, ...args]);
      };
    };
    for (const method of ttq.methods) {
      ttq.setAndDefer(ttq, method);
    }
    ttq.load = (id: string) => {
      const baseUrl = "https://analytics.tiktok.com/i18n/pixel/events.js";
      ttq._i = ttq._i || {};
      ttq._i[id] = Object.assign([] as unknown[], { _u: baseUrl });
      ttq._t = ttq._t || {};
      ttq._t[id] = Date.now();
      ttq._o = ttq._o || {};
      ttq._o[id] = {};
      appendAsyncScript(`${baseUrl}?sdkid=${encodeURIComponent(id)}&lib=${libName}`);
    };
    ttq.load(TRACKING_CONFIG.tiktokPixelId);
  }
}

export function trackPageView(path: string): void {
  if (typeof window === "undefined") return;
  if (TRACKING_CONFIG.ga4Id && window.gtag) {
    window.gtag("event", "page_view", {
      page_path: path,
      page_location: window.location.href,
      page_title: document.title,
    });
  }
  if (TRACKING_CONFIG.metaPixelId && window.fbq) {
    window.fbq("track", "PageView");
  }
  if (TRACKING_CONFIG.xPixelId && window.twq) {
    if (xInitialConfigFired) {
      // Initial pageview is emitted by twq("config", id); skip duplicate first call.
      xInitialConfigFired = false;
    } else {
      window.twq("track", "PageView");
    }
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
  if (TRACKING_CONFIG.googleAdsId && window.gtag) {
    const sendTo = TRACKING_CONFIG.googleAdsSignupLabel
      ? `${TRACKING_CONFIG.googleAdsId}/${TRACKING_CONFIG.googleAdsSignupLabel}`
      : TRACKING_CONFIG.googleAdsId;
    window.gtag("event", "conversion", { send_to: sendTo });
  }
  if (TRACKING_CONFIG.metaPixelId && window.fbq) {
    window.fbq("track", "CompleteRegistration");
  }
  if (TRACKING_CONFIG.xPixelId && window.twq) {
    if (TRACKING_CONFIG.xSignupEventId) {
      window.twq("event", TRACKING_CONFIG.xSignupEventId, {});
    } else {
      window.twq("track", "SignUp");
    }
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
