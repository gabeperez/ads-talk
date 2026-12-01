import type { CreativeTags } from "../core/types.ts";

// Tags a creative asset using Gemini Flash (via Cloudflare AI Gateway if configured)
// or falls back to deterministic copy/metadata extraction when no BYOK key is set yet.
export async function tagCreativeAsset(params: {
  title: string;
  caption?: string | null;
  mediaType: string;
  durationSec?: number | null;
  geminiApiKey?: string;
  aiGatewayUrl?: string;
}): Promise<CreativeTags> {
  const now = new Date().toISOString();

  if (params.geminiApiKey) {
    try {
      const base = params.aiGatewayUrl
        ? `${params.aiGatewayUrl.replace(/\/$/, "")}/google-ai-studio/v1beta/models/gemini-2.5-flash:generateContent`
        : "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";

      const prompt = [
        "Classify this ad/organic social creative into strict JSON with keys:",
        "hook, format, length, offer, talent, text_overlay, cta.",
        "Keep each value 1-3 words max. Return JSON only.",
        `Title: ${params.title}`,
        `Caption: ${params.caption ?? ""}`,
        `MediaType: ${params.mediaType}`,
        `DurationSec: ${params.durationSec ?? "unknown"}`,
      ].join("\n");

      const res = await fetch(`${base}?key=${encodeURIComponent(params.geminiApiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json" },
        }),
      });

      if (res.ok) {
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) {
          const parsed = JSON.parse(text) as CreativeTags;
          return { ...parsed, tagged_at: now };
        }
      }
    } catch {
      // Fall back cleanly to deterministic classifier so tagging pipelines never fail silently.
    }
  }

  const combined = `${params.title} ${params.caption ?? ""}`.toLowerCase();
  const hook = combined.includes("?")
    ? "Question Hook"
    : combined.includes("stop") || combined.includes("don't") || combined.includes("mistake")
      ? "Pattern Interrupt"
      : combined.includes("how ") || combined.includes("demo")
        ? "Product Demo"
        : combined.includes("ugc") || combined.includes("pov")
          ? "UGC Story"
          : "Direct Value";

  const format =
    params.mediaType === "video"
      ? combined.includes("ugc")
        ? "UGC Video"
        : combined.includes("reel") || combined.includes("tiktok")
          ? "Short Vertical Video"
          : "Studio Video"
      : params.mediaType === "carousel"
        ? "Multi-Card Carousel"
        : "Static Graphic";

  const length =
    params.durationSec == null
      ? params.mediaType === "video"
        ? "15-30s"
        : "Static"
      : params.durationSec <= 15
        ? "Under 15s"
        : params.durationSec <= 30
          ? "15-30s"
          : "30s+";

  const offer = combined.includes("%") || combined.includes("off") || combined.includes("sale")
    ? "Discount / Promo"
    : combined.includes("free") || combined.includes("trial")
      ? "Free Trial"
      : combined.includes("ticket") || combined.includes("limited")
        ? "Limited Access"
        : "Brand / Core Value";

  const talent = combined.includes("founder")
    ? "Founder"
    : combined.includes("ugc") || combined.includes("creator")
      ? "Creator / UGC"
      : "Product-Only";

  const cta = combined.includes("shop") || combined.includes("buy")
    ? "Shop Now"
    : combined.includes("book") || combined.includes("ticket")
      ? "Book Now"
      : combined.includes("sign up") || combined.includes("start")
        ? "Sign Up"
        : "Learn More";

  return {
    hook,
    format,
    length,
    offer,
    talent,
    text_overlay: combined.includes("caption") || params.mediaType === "video" ? "Captions / Hook Text" : "Clean Visual",
    cta,
    tagged_at: now,
  };
}
