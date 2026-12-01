import { loadFont as loadFraunces } from "@remotion/google-fonts/Fraunces";
import { loadFont as loadIbmPlexMono } from "@remotion/google-fonts/IBMPlexMono";
import { loadFont as loadPlusJakarta } from "@remotion/google-fonts/PlusJakartaSans";
import { linearTiming, TransitionSeries } from "@remotion/transitions";
import { fade } from "@remotion/transitions/fade";
import { AbsoluteFill, Easing, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";

const { fontFamily: fraunces } = loadFraunces();
const { fontFamily: jakarta } = loadPlusJakarta();
const { fontFamily: plexMono } = loadIbmPlexMono();

function SceneOneCreativeStudio() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const cards = [
    {
      channel: "META ADS · PAID",
      title: "Studio Walkthru 15s",
      metricLabel: "ROAS",
      metricVal: "6.53x",
      sub: "Hook 3s: 33.7%",
      accent: "#0F625E",
      badge: "Top Paid Winner",
      delay: 10,
    },
    {
      channel: "IG REELS · ORGANIC",
      title: "Behind the Exhibition",
      metricLabel: "ENG %",
      metricVal: "10.5%",
      sub: "$0 spend · 36k reach",
      accent: "#C2410C",
      badge: "Boost Candidate",
      delay: 24,
    },
    {
      channel: "TIKTOK · SPARK AD",
      title: "Creator Unboxing Cut",
      metricLabel: "CPA",
      metricVal: "$14.20",
      sub: "Hold 15s: 41.2%",
      accent: "#0F625E",
      badge: "Vision Tagged: UGC",
      delay: 38,
    },
  ];

  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#F8F5F0",
        color: "#1C1917",
        fontFamily: jakarta,
        padding: 56,
        display: "flex",
        flexDirection: "row",
        gap: 44,
        alignItems: "center",
      }}
    >
      {/* Left editorial photo frame with subtle motion */}
      <div
        style={{
          width: 520,
          height: 608,
          borderRadius: 14,
          overflow: "hidden",
          border: "1px solid #E5DFD5",
          position: "relative",
          flexShrink: 0,
        }}
      >
        <Img
          src={staticFile("media/studio-proofing-table.jpg")}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            scale: interpolate(frame, [0, 120], [1.0, 1.06], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            }),
          }}
        />
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: "linear-gradient(to top, rgba(20,18,16,0.82) 0%, rgba(20,18,16,0.08) 55%)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "flex-end",
            padding: 32,
          }}
        >
          <span
            style={{
              fontFamily: plexMono,
              fontSize: 13,
              letterSpacing: 1.2,
              color: "#38BDB2",
              fontWeight: 600,
            }}
          >
            01 / CREATIVE PROOFING STUDIO
          </span>
          <div
            style={{
              fontFamily: fraunces,
              fontSize: 38,
              lineHeight: 1.12,
              color: "#F5F2EC",
              marginTop: 10,
              fontWeight: 500,
            }}
          >
            Paid &amp; organic creatives ranked side by side.
          </div>
        </div>
      </div>

      {/* Right stacked proofing cards */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontFamily: fraunces, fontSize: 22, fontWeight: 600 }}>Ads Talk</span>
          <span
            style={{
              fontFamily: plexMono,
              fontSize: 13,
              padding: "6px 12px",
              borderRadius: 9999,
              backgroundColor: "#E3F1EF",
              color: "#0F625E",
              border: "1px solid #0F625E",
              fontWeight: 600,
            }}
          >
            Workspace: Client Studio
          </span>
        </div>

        {cards.map((card) => {
          const prog = spring({ frame: frame - card.delay, fps, config: { damping: 20, stiffness: 120 } });
          return (
            <div
              key={card.title}
              style={{
                backgroundColor: "#FFFDF9",
                border: "1px solid #E5DFD5",
                borderRadius: 12,
                padding: "20px 24px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                opacity: interpolate(prog, [0, 1], [0, 1]),
                translate: `0px ${interpolate(prog, [0, 1], [28, 0])}px`,
              }}
            >
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span style={{ fontFamily: plexMono, fontSize: 12, color: "#57534E" }}>
                    {card.channel}
                  </span>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      padding: "2px 10px",
                      borderRadius: 9999,
                      backgroundColor: card.accent === "#C2410C" ? "#FDEDE4" : "#E3F1EF",
                      color: card.accent,
                      border: `1px solid ${card.accent}`,
                    }}
                  >
                    {card.badge}
                  </span>
                </div>
                <div style={{ fontSize: 22, fontWeight: 700, marginTop: 6 }}>{card.title}</div>
                <div style={{ fontFamily: plexMono, fontSize: 13, color: "#57534E", marginTop: 4 }}>
                  {card.sub}
                </div>
              </div>
              <div
                style={{
                  backgroundColor: "#EFEAE1",
                  borderRadius: 8,
                  padding: "12px 18px",
                  textAlign: "right",
                  minWidth: 118,
                }}
              >
                <div style={{ fontFamily: plexMono, fontSize: 11, color: "#57534E" }}>{card.metricLabel}</div>
                <div style={{ fontFamily: plexMono, fontSize: 26, fontWeight: 600, color: card.accent }}>
                  {card.metricVal}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

function SceneTwoDynamicDashboard() {
  const frame = useCurrentFrame();
  const promptChars = Math.floor(
    interpolate(frame, [4, 48], [0, 56], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }),
  );
  const fullPrompt = "Compare Meta vs TikTok CPA & blended MER across 30 days";
  const curveReveal = interpolate(frame, [30, 95], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.bezier(0.22, 1, 0.36, 1),
  });

  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#141210",
        color: "#F5F2EC",
        fontFamily: jakarta,
        padding: 56,
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
      }}
    >
      {/* Subtle darkroom ambiance photo blended into right corner */}
      <Img
        src={staticFile("media/studio-darkroom-monitor.jpg")}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
          opacity: 0.16,
        }}
      />

      <div style={{ position: "relative", zIndex: 1 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontFamily: plexMono, fontSize: 13, color: "#38BDB2", fontWeight: 600 }}>
            02 / REMOTE MCP + DYNAMIC DASHBOARDS
          </span>
          <span
            style={{
              fontFamily: plexMono,
              fontSize: 13,
              color: "#B8B0A4",
              padding: "6px 14px",
              borderRadius: 6,
              backgroundColor: "#1E1B18",
              border: "1px solid #2E2A25",
            }}
          >
            Claude · ChatGPT · Gemini Subscriptions
          </span>
        </div>

        <div
          style={{
            marginTop: 22,
            backgroundColor: "#1E1B18",
            border: "1px solid #7A7268",
            borderRadius: 10,
            padding: "18px 24px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span style={{ fontFamily: plexMono, fontSize: 20, color: "#F5F2EC" }}>
            &ldquo;{fullPrompt.slice(0, promptChars)}
            {frame % 16 < 8 && promptChars < fullPrompt.length ? "|" : ""}&rdquo;
          </span>
          <span
            style={{
              fontFamily: plexMono,
              fontSize: 13,
              fontWeight: 600,
              padding: "8px 14px",
              borderRadius: 6,
              backgroundColor: "#38BDB2",
              color: "#141210",
            }}
          >
            render_dashboard
          </span>
        </div>
      </div>

      {/* Live Semantic KPIs + Animated SVG Area Chart */}
      <div style={{ position: "relative", zIndex: 1, display: "flex", gap: 24, marginTop: 24, flex: 1 }}>
        <div style={{ width: 320, display: "flex", flexDirection: "column", gap: 16 }}>
          {[
            { label: "BLENDED MER", val: "5.93x", delta: "Verified Semantic SQL", color: "#38BDB2" },
            { label: "BLENDED CPA", val: "$15.17", delta: "-18.4% vs prior 30d", color: "#38BDB2" },
            { label: "ATTRIBUTION", val: "11 Channels", delta: "Paid + Organic + GA4 + CSV", color: "#FB923C" },
          ].map((k, idx) => (
            <div
              key={k.label}
              style={{
                flex: 1,
                backgroundColor: "#1E1B18",
                border: "1px solid #2E2A25",
                borderRadius: 12,
                padding: "18px 22px",
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
                opacity: interpolate(frame, [20 + idx * 10, 36 + idx * 10], [0, 1], {
                  extrapolateLeft: "clamp",
                  extrapolateRight: "clamp",
                }),
              }}
            >
              <span style={{ fontFamily: plexMono, fontSize: 12, color: "#B8B0A4" }}>{k.label}</span>
              <span style={{ fontFamily: plexMono, fontSize: 34, fontWeight: 600, color: k.color, marginTop: 4 }}>
                {k.val}
              </span>
              <span style={{ fontSize: 13, color: "#B8B0A4", marginTop: 4 }}>{k.delta}</span>
            </div>
          ))}
        </div>

        <div
          style={{
            flex: 1,
            backgroundColor: "#1E1B18",
            border: "1px solid #2E2A25",
            borderRadius: 12,
            padding: 28,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <span style={{ fontFamily: fraunces, fontSize: 24, fontWeight: 500 }}>
              Daily Spend vs. Attributed Revenue
            </span>
            <span style={{ fontFamily: plexMono, fontSize: 12, color: "#B8B0A4" }}>
              7d_click_1d_view · USD
            </span>
          </div>
          <svg viewBox="0 0 740 310" style={{ width: "100%", flex: 1, marginTop: 18 }}>
            <defs>
              <clipPath id="revealClip">
                <rect x="0" y="0" width={740 * curveReveal} height="310" />
              </clipPath>
            </defs>
            {[60, 130, 200, 270].map((y) => (
              <line key={y} x1="0" y1={y} x2="740" y2={y} stroke="#2E2A25" strokeDasharray="4 4" />
            ))}
            <g clipPath="url(#revealClip)">
              <path
                d="M 10 230 C 120 210, 180 150, 280 140 C 390 128, 480 95, 590 70 C 660 55, 700 40, 730 32 L 730 290 L 10 290 Z"
                fill="rgba(56, 189, 178, 0.18)"
              />
              <path
                d="M 10 230 C 120 210, 180 150, 280 140 C 390 128, 480 95, 590 70 C 660 55, 700 40, 730 32"
                fill="none"
                stroke="#38BDB2"
                strokeWidth="4"
              />
              <path
                d="M 10 268 C 130 260, 220 245, 340 240 C 460 234, 580 220, 730 210"
                fill="none"
                stroke="#F97316"
                strokeWidth="3.5"
              />
            </g>
          </svg>
        </div>
      </div>
    </AbsoluteFill>
  );
}

function SceneThreeGuardedLaunch() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const cardIn = spring({ frame, fps, config: { damping: 20, stiffness: 120 } });
  const isApproved = frame >= 52;
  const isActive = frame >= 86;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#F8F5F0",
        color: "#1C1917",
        fontFamily: jakarta,
        padding: 56,
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span style={{ fontFamily: plexMono, fontSize: 13, color: "#C2410C", fontWeight: 600 }}>
          03 / APPROVAL-GATED CAMPAIGN EXECUTION
        </span>
        <span style={{ fontFamily: plexMono, fontSize: 13, color: "#57534E" }}>
          Cloudflare Workers · D1 · Private R2 · Durable Objects
        </span>
      </div>

      <div
        style={{
          backgroundColor: "#FFFDF9",
          border: "1px solid #E5DFD5",
          borderRadius: 14,
          padding: 36,
          opacity: interpolate(cardIn, [0, 1], [0, 1]),
          translate: `0px ${interpolate(cardIn, [0, 1], [24, 0])}px`,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
          <div>
            <div style={{ fontFamily: plexMono, fontSize: 13, color: "#0F625E", fontWeight: 600 }}>
              META ADS · OFFICIAL MCP · DRAFTED VIA CLAUDE
            </div>
            <div style={{ fontFamily: fraunces, fontSize: 34, fontWeight: 500, marginTop: 6 }}>
              Reels Winner Amplification Test
            </div>
            <div style={{ fontFamily: plexMono, fontSize: 14, color: "#57534E", marginTop: 6 }}>
              2026Q4_META_CONVERSIONS_US-JP_REELS-WINNER · Mandatory UTMs Enforced
            </div>
          </div>

          <div
            style={{
              backgroundColor: "#EFEAE1",
              borderRadius: 10,
              padding: "14px 22px",
              textAlign: "right",
            }}
          >
            <div style={{ fontFamily: plexMono, fontSize: 12, color: "#57534E" }}>MAX 7-DAY EXPOSURE</div>
            <div style={{ fontFamily: plexMono, fontSize: 30, fontWeight: 600, color: "#C2410C" }}>
              $700.00
            </div>
            <div style={{ fontFamily: plexMono, fontSize: 12, color: "#57534E" }}>$100/day · Within Cap</div>
          </div>
        </div>

        {/* 2-Step Approval State Bar */}
        <div
          style={{
            marginTop: 30,
            paddingTop: 26,
            borderTop: "1px solid #E5DFD5",
            display: "flex",
            alignItems: "center",
            gap: 18,
          }}
        >
          <div
            style={{
              padding: "14px 22px",
              borderRadius: 8,
              backgroundColor: isApproved ? "#E3F1EF" : "#C2410C",
              color: isApproved ? "#0F625E" : "#FFFFFF",
              border: isApproved ? "1px solid #0F625E" : "1px solid transparent",
              fontWeight: 700,
              fontSize: 16,
            }}
          >
            {isApproved ? "✓ Step 1: Staged PAUSED" : "Step 1: Approve & Stage PAUSED"}
          </div>

          <div
            style={{
              padding: "14px 22px",
              borderRadius: 8,
              backgroundColor: isActive ? "#0F625E" : isApproved ? "#C2410C" : "#EFEAE1",
              color: isActive || isApproved ? "#FFFFFF" : "#57534E",
              fontWeight: 700,
              fontSize: 16,
            }}
          >
            {isActive ? "✓ Step 2: Live & Audited" : "Step 2: Confirm Activate Live"}
          </div>

          <div
            style={{
              marginLeft: "auto",
              fontFamily: plexMono,
              fontSize: 13,
              color: "#0F625E",
              fontWeight: 600,
            }}
          >
            1-Click Rollback &amp; Kill Switch Ready
          </div>
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <div style={{ fontFamily: fraunces, fontSize: 30, fontWeight: 600 }}>Ads Talk</div>
        <div style={{ fontFamily: plexMono, fontSize: 16, color: "#0F625E", fontWeight: 600 }}>
          ads.gabe.social · Open Self-Hostable Cloudflare Stack
        </div>
      </div>
    </AbsoluteFill>
  );
}

export function AdsTalkShowcase() {
  return (
    <TransitionSeries>
      <TransitionSeries.Sequence durationInFrames={125}>
        <SceneOneCreativeStudio />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition
        presentation={fade()}
        timing={linearTiming({ durationInFrames: 15 })}
      />
      <TransitionSeries.Sequence durationInFrames={130}>
        <SceneTwoDynamicDashboard />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition
        presentation={fade()}
        timing={linearTiming({ durationInFrames: 15 })}
      />
      <TransitionSeries.Sequence durationInFrames={135}>
        <SceneThreeGuardedLaunch />
      </TransitionSeries.Sequence>
    </TransitionSeries>
  );
}
