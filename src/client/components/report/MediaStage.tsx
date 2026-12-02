import { ArrowSquareOut, CaretLeft, CaretRight } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type KeyboardEvent, type TouchEvent } from "react";
import type { CreativeMediaItem, CreativeMediaResponse } from "../../../core/creative-media-types.ts";
import type { CreativeRow } from "../../../core/report-types.ts";
import { ApiError, apiFetch } from "../../lib/api.ts";
import { Thumb } from "./Creatives.tsx";

type View = { id: string; label: string };

// Shows a creative the way it ran: the video or images from the platform, or Meta's own
// placement previews. Links are temporary, so they are fetched each time the modal opens.
export function MediaStage({ workspaceId, creative }: { workspaceId: string; creative: CreativeRow }) {
  const [media, setMedia] = useState<CreativeMediaResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<string>("direct");

  useEffect(() => {
    let active = true;
    setMedia(null);
    setError(null);
    apiFetch<CreativeMediaResponse>(`/api/w/${workspaceId}/creatives/${encodeURIComponent(creative.id)}/media`)
      .then((m) => {
        if (!active) return;
        setMedia(m);
        setView(m.kind !== "none" ? "direct" : m.previews?.[0]?.format ?? "direct");
      })
      .catch((err) => active && setError(err instanceof ApiError ? err.message : "Could not load the media."));
    return () => {
      active = false;
    };
  }, [workspaceId, creative.id]);

  if (!media && !error) {
    return (
      <div aria-busy="true" className="space-y-2">
        <p role="status" className="sr-only">
          Loading media
        </p>
        <div className="aspect-[4/5] w-full animate-pulse rounded-lg" style={{ backgroundColor: "var(--bg-sunken)" }} />
      </div>
    );
  }

  const previews = media?.previews ?? [];
  const hasDirect = Boolean(media && media.kind !== "none");
  const views: View[] = [
    ...(hasDirect ? [{ id: "direct", label: media!.kind === "embed" ? "Video" : media!.kind === "video" ? "Video" : "Media" }] : []),
    ...previews.map((p) => ({ id: p.format, label: p.label })),
  ];
  const preview = previews.find((p) => p.format === view);

  return (
    <div className="space-y-3">
      {views.length > 1 && (
        <div role="tablist" aria-label="How to view this creative" className="flex flex-wrap gap-1.5">
          {views.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={view === v.id}
              onClick={() => setView(v.id)}
              className="min-h-[44px] rounded-md border px-3 text-xs font-semibold"
              style={{
                borderColor: view === v.id ? "var(--brand-teal)" : "var(--border-subtle)",
                backgroundColor: view === v.id ? "var(--bg-sunken)" : "transparent",
                color: view === v.id ? "var(--ink-primary)" : "var(--ink-secondary)",
              }}
            >
              {v.label}
            </button>
          ))}
        </div>
      )}

      {preview ? (
        <PreviewFrame src={preview.iframeSrc} label={`${preview.label} preview of ${creative.title}`} vertical={preview.aspect === "vertical"} />
      ) : media && hasDirect ? (
        <DirectMedia media={media} title={creative.title} />
      ) : (
        <div className="flex justify-center rounded-lg p-2" style={{ backgroundColor: "var(--bg-sunken)" }}>
          <Thumb c={creative} size={320} />
        </div>
      )}

      {(error || (media?.note && !preview)) && (
        <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
          {error ?? media?.note}
        </p>
      )}
      {media?.kind === "video" && view === "direct" && (
        <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
          {media.video?.expiresHint}
        </p>
      )}
      {media?.permalink && (
        <a
          href={media.permalink}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex min-h-[44px] items-center gap-1 text-sm font-semibold underline"
          style={{ color: "var(--brand-teal)" }}
        >
          Open original post <ArrowSquareOut size={14} aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

function PreviewFrame({ src, label, vertical }: { src: string; label: string; vertical: boolean }) {
  return (
    <div
      className="mx-auto w-full overflow-hidden rounded-lg"
      style={{ maxWidth: vertical ? 340 : 460, aspectRatio: vertical ? "9 / 16" : "4 / 5", backgroundColor: "var(--bg-sunken)" }}
    >
      <iframe
        src={src}
        title={label}
        className="h-full w-full border-0"
        loading="lazy"
        referrerPolicy="no-referrer"
        // Meta's preview needs scripts and its own cookies to play video; it cannot reach this page.
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
      />
    </div>
  );
}

function DirectMedia({ media, title }: { media: CreativeMediaResponse; title: string }) {
  if (media.kind === "embed" && media.embed) {
    return (
      <div className="aspect-video w-full overflow-hidden rounded-lg" style={{ backgroundColor: "var(--bg-sunken)" }}>
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(media.embed.videoId)}?rel=0`}
          title={`Video: ${title}`}
          className="h-full w-full border-0"
          loading="lazy"
          allow="encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
        />
      </div>
    );
  }
  if (media.kind === "video" && media.video) {
    return <VideoPlayer url={media.video.url} poster={media.video.posterUrl} title={title} />;
  }
  const items: CreativeMediaItem[] =
    media.kind === "carousel" && media.items?.length
      ? media.items
      : (media.images ?? []).map((i) => ({ type: "image" as const, ...i }));
  if (items.length > 1) return <Carousel items={items} title={title} />;
  if (items[0]) return <MediaItemView item={items[0]} title={title} />;
  return null;
}

function VideoPlayer({ url, poster, title }: { url: string; poster: string | null | undefined; title: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <p className="rounded-lg p-4 text-sm" style={{ backgroundColor: "var(--bg-sunken)", color: "var(--ink-secondary)" }}>
        The video link has expired or was blocked. Close and reopen this ad to get a fresh link.
      </p>
    );
  }
  return (
    <video
      src={url}
      poster={poster ?? undefined}
      controls
      playsInline
      preload="metadata"
      onError={() => setFailed(true)}
      aria-label={`Video: ${title}`}
      className="max-h-[70dvh] w-full rounded-lg object-contain"
      style={{ backgroundColor: "#000" }}
    />
  );
}

function MediaItemView({ item, title }: { item: CreativeMediaItem; title: string }) {
  if (item.type === "video") return <VideoPlayer url={item.url} poster={item.posterUrl} title={title} />;
  return (
    <img
      src={item.url}
      alt={`Creative: ${title}`}
      width={item.width}
      height={item.height}
      className="max-h-[70dvh] w-full rounded-lg object-contain"
      style={{ backgroundColor: "var(--bg-sunken)" }}
    />
  );
}

function Carousel({ items, title }: { items: CreativeMediaItem[]; title: string }) {
  const [i, setI] = useState(0);
  const touchX = useRef<number | null>(null);
  const go = (delta: number) => setI((cur) => (cur + delta + items.length) % items.length);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      go(-1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      go(1);
    }
  };
  const onTouchStart = (e: TouchEvent) => {
    touchX.current = e.touches[0]?.clientX ?? null;
  };
  const onTouchEnd = (e: TouchEvent) => {
    const start = touchX.current;
    const end = e.changedTouches[0]?.clientX;
    touchX.current = null;
    if (start === null || end === undefined || Math.abs(end - start) < 40) return;
    go(end < start ? 1 : -1);
  };
  return (
    <div
      role="group"
      aria-roledescription="carousel"
      aria-label={`${title}, ${items.length} slides`}
      tabIndex={0}
      onKeyDown={onKey}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      className="space-y-2 outline-none"
    >
      <div aria-live="polite">
        <p className="sr-only">
          Slide {i + 1} of {items.length}
        </p>
        <MediaItemView key={i} item={items[i]!} title={`${title}, slide ${i + 1}`} />
      </div>
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={() => go(-1)} aria-label="Previous slide" className="btn-secondary inline-flex h-11 w-11 items-center justify-center p-0">
          <CaretLeft size={18} aria-hidden="true" />
        </button>
        <div className="flex flex-wrap justify-center gap-1">
          {items.map((_, n) => (
            <button
              key={n}
              type="button"
              onClick={() => setI(n)}
              aria-label={`Go to slide ${n + 1}`}
              aria-current={n === i}
              className="inline-flex h-11 w-7 items-center justify-center"
            >
              <span
                className="block h-2 w-2 rounded-full"
                style={{ backgroundColor: n === i ? "var(--brand-teal)" : "var(--border-strong, var(--ink-secondary))" }}
              />
            </button>
          ))}
        </div>
        <button type="button" onClick={() => go(1)} aria-label="Next slide" className="btn-secondary inline-flex h-11 w-11 items-center justify-center p-0">
          <CaretRight size={18} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
