import { ArrowSquareOut, ImageSquare, VideoCamera } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import type { CreativeRow } from "../../../core/report-types.ts";
import { channelLabel, deltaPct, deltaTone, formatDelta, money, num, toneColor } from "./format.ts";
import { fmtMetric, METRICS } from "./metrics.ts";
import { MediaStage } from "./MediaStage.tsx";
import { ChannelChip, EmptyNote, Modal, Section, SegTabs, Sparkline, StatTile } from "./ui.tsx";

type CreativeSort = "spend" | "clicks" | "ctr" | "conversions" | "cpa" | "engagement";

export function Thumb({ c, size = 56 }: { c: CreativeRow; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (c.thumbUrl && !broken) {
    return (
      <img
        src={c.thumbUrl}
        alt=""
        loading="lazy"
        onError={() => setBroken(true)}
        className="shrink-0 rounded object-cover"
        style={{ width: size, height: size, backgroundColor: "var(--bg-sunken)" }}
      />
    );
  }
  const Icon = c.mediaType === "video" ? VideoCamera : ImageSquare;
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded"
      style={{ width: size, height: size, backgroundColor: "var(--bg-sunken)", color: "var(--ink-secondary)" }}
    >
      <Icon size={size / 2.5} />
    </span>
  );
}

function sortValue(c: CreativeRow, k: CreativeSort): number {
  const m = c.metrics;
  switch (k) {
    case "ctr":
      return m.impressions >= 500 ? m.ctr : -1;
    case "cpa":
      return m.conversions > 0 ? -m.cpa : Number.NEGATIVE_INFINITY;
    case "engagement":
      return m.organicEngagements;
    default:
      return m[k];
  }
}

export function CreativeBoard({
  creatives,
  currency,
  onOpen,
}: {
  creatives: CreativeRow[];
  currency: string;
  onOpen: (c: CreativeRow) => void;
}) {
  const hasOrganic = creatives.some((c) => c.sourceType === "organic");
  const [sort, setSort] = useState<CreativeSort>("spend");
  const [channel, setChannel] = useState("all");
  const channels = useMemo(() => [...new Set(creatives.map((c) => c.channel))], [creatives]);
  const rows = useMemo(
    () =>
      creatives
        .filter((c) => channel === "all" || c.channel === channel)
        .filter((c) => (sort === "cpa" ? c.metrics.conversions > 0 : true))
        .filter((c) => (sort === "ctr" ? c.metrics.impressions >= 500 : true))
        .sort((a, b) => sortValue(b, sort) - sortValue(a, sort))
        .slice(0, 24),
    [creatives, channel, sort],
  );

  const tabs: Array<{ id: CreativeSort; label: string }> = [
    { id: "spend", label: "Spend" },
    { id: "clicks", label: "Clicks" },
    { id: "ctr", label: "Click rate" },
    { id: "conversions", label: "Conversions" },
    { id: "cpa", label: "Cheapest conversion" },
    ...(hasOrganic ? [{ id: "engagement" as const, label: "Engagement" }] : []),
  ];

  return (
    <Section
      title="Top creatives"
      caption="Ads and posts ranked by the selected measure. Click rate needs at least 500 impressions to rank, so tiny tests do not top the list."
      actions={
        <>
          <SegTabs label="Rank creatives by" value={sort} onChange={setSort} options={tabs} />
          {channels.length > 1 && (
            <>
              <label className="sr-only" htmlFor="cre-channel">
                Channel
              </label>
              <select id="cre-channel" value={channel} onChange={(e) => setChannel(e.target.value)} className="studio-input w-auto py-1 text-xs">
                <option value="all">All channels</option>
                {channels.map((ch) => (
                  <option key={ch} value={ch}>
                    {channelLabel(ch)}
                  </option>
                ))}
              </select>
            </>
          )}
        </>
      }
    >
      {rows.length === 0 ? (
        <EmptyNote>No creatives match this measure in the selection.</EmptyNote>
      ) : (
        <ol className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {rows.map((c, i) => {
            const d = deltaPct(c.metrics.clicks, c.previous?.clicks);
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => onOpen(c)}
                  className="flex w-full items-center gap-3 rounded-lg border p-2.5 text-left"
                  style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-sunken)" }}
                >
                  <span className="font-mono-num w-6 shrink-0 text-center text-xs font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    {i + 1}
                  </span>
                  <Thumb c={c} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold" title={c.title}>
                      {c.title}
                    </span>
                    <span className="block truncate text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                      {channelLabel(c.channel)}
                      {c.campaignNames[0] ? ` · ${c.campaignNames[0]}` : ""}
                    </span>
                    <span className="mt-0.5 block font-mono-num text-xs">
                      {c.sourceType === "paid" ? `${money(c.metrics.spend, currency)} · ` : ""}
                      {num(c.metrics.clicks)} clicks · {c.metrics.impressions > 0 ? `${c.metrics.ctr.toFixed(2)}%` : "n/a"}
                      {c.metrics.conversions > 0 && ` · ${num(c.metrics.conversions)} conv.`}
                      {c.sourceType === "organic" && ` · ${num(c.metrics.organicEngagements)} engagements`}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-0.5">
                    <Sparkline values={c.spark} width={56} height={20} label={`Daily clicks for ${c.title}`} />
                    {d !== null && (
                      <span className="font-mono-num text-[11px]" style={{ color: toneColor(deltaTone(d, true)) }}>
                        {formatDelta(d)}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </Section>
  );
}

export function CreativeModal({
  workspaceId,
  creative,
  currency,
  onClose,
}: {
  workspaceId: string;
  creative: CreativeRow | null;
  currency: string;
  onClose: () => void;
}) {
  const c = creative;
  return (
    <Modal open={Boolean(c)} title={c?.title ?? "Creative"} onClose={onClose} wide>
      {c && (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <MediaStage workspaceId={workspaceId} creative={c} />
          <div className="min-w-0 space-y-4">
            <div className="space-y-2 text-sm">
              <div className="flex flex-wrap gap-1.5">
                <ChannelChip label={channelLabel(c.channel)} />
                <ChannelChip label={c.sourceType === "paid" ? "Paid" : "Organic"} />
                <ChannelChip label={c.mediaType} />
              </div>
              {c.campaignNames.length > 0 && (
                <p>
                  <span style={{ color: "var(--ink-secondary)" }}>Campaign{c.campaignNames.length > 1 ? "s" : ""}: </span>
                  {c.campaignNames.join(", ")}
                </p>
              )}
              {c.caption && <p className="max-h-40 overflow-y-auto whitespace-pre-line break-words leading-relaxed">{c.caption}</p>}
              {c.landingUrl && (
                <a
                  href={c.landingUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex min-h-[44px] items-center gap-1 font-semibold underline"
                  style={{ color: "var(--brand-teal)" }}
                >
                  Open destination <ArrowSquareOut size={14} aria-hidden="true" />
                </a>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(["spend", "impressions", "clicks", "ctr", "landingPageViews", "conversions", "cpa", "frequency"] as const).map((k) => {
                const def = METRICS[k]!;
                const d = c.previous ? deltaPct(c.metrics[k], c.previous[k]) : null;
                return (
                  <StatTile
                    key={k}
                    label={def.label}
                    tip={def.tip}
                    value={fmtMetric(def, c.metrics, currency)}
                    sub={d !== null ? <span style={{ color: toneColor(deltaTone(d, def.higherIsBetter)) }}>{formatDelta(d)} vs before</span> : undefined}
                  />
                );
              })}
            </div>
            {c.spark.length > 1 && (
              <div className="min-w-0">
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                  Daily clicks across the range
                </p>
                <Sparkline values={c.spark} width={420} height={60} label="Daily clicks" />
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
