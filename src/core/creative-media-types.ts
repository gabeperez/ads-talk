// GET /api/w/:wsId/creatives/:creativeId/media
// Resolved on demand from the platform. URLs are temporary CDN links and are never stored.

export type CreativeMediaKind = "video" | "image" | "carousel" | "embed" | "none";

export type MetaPreviewFormat =
  | "INSTAGRAM_STANDARD"
  | "INSTAGRAM_STORY"
  | "INSTAGRAM_REELS"
  | "MOBILE_FEED_STANDARD"
  | "DESKTOP_FEED_STANDARD";

export interface CreativeMediaItem {
  type: "image" | "video";
  url: string;
  posterUrl?: string | null;
  width?: number;
  height?: number;
}

export interface CreativeMediaResponse {
  creativeId: string;
  kind: CreativeMediaKind;
  video?: { url: string; posterUrl: string | null; expiresHint: string };
  images?: Array<{ url: string; width?: number; height?: number }>;
  // Carousel slides in order (kind "carousel"); may mix images and videos.
  items?: CreativeMediaItem[];
  // Meta placement previews, rendered as iframes hosted by Facebook.
  previews?: Array<{ format: MetaPreviewFormat; label: string; iframeSrc: string; aspect: "feed" | "vertical" }>;
  embed?: { provider: "youtube"; videoId: string };
  permalink?: string | null;
  note?: string;
}
