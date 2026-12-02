import { ImageSquare, Play } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import type { CreativeRow, OrganicPost, ReportResponse } from "../../../core/report-types.ts";
import { StudioChartTooltip } from "../StudioTooltip.tsx";
import { channelLabel, derive, emptyTotals, num, shortDate } from "./format.ts";
import { KpiCard, type KpiCardProps } from "./Kpi.tsx";
import { Section } from "./ui.tsx";

type SortKey = "engagementRate" | "reach" | "likes" | "comments" | "newest";

const FORMAT_LABEL: Record<string, string> = { image: "Post", video: "Video", carousel: "Carousel", text: "Text" };
const FORMAT_COLOR: Record<string, string> = {
  image: "var(--fam-reach)",
  video: "var(--fam-social)",
  carousel: "var(--fam-efficiency)",
  text: "var(--chart-5)",
};

const views = (p: OrganicPost) => Math.max(p.impressions, p.reach);

function medianOf(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  if (v.length === 0) return 0;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}
const meanOf = (values: number[]) => (values.length ? values.reduce((s, x) => s + x, 0) / values.length : 0);

// The creative modal takes a report CreativeRow; organic posts carry the same fields.
export function postToCreative(p: OrganicPost, report: ReportResponse): CreativeRow {
  const existing = report.creatives.find((c) => c.id === p.creativeId);
  if (existing) return existing;
  const t = { ...emptyTotals(), impressions: p.impressions, reach: p.reach, organicEngagements: p.engagements };
  return {
    id: p.creativeId,
    title: p.title,
    channel: p.channel,
    sourceType: "organic",
    mediaType: p.mediaType,
    thumbUrl: p.thumbUrl,
    landingUrl: p.permalink,
    caption: p.caption,
    campaignIds: [],
    campaignNames: [],
    metrics: derive(t),
    previous: null,
    spark: [],
  };
}

export function SocialSection({ report, onOpen }: { report: ReportResponse; onOpen: (c: CreativeRow) => void }) {
  const posts = report.organicPosts ?? [];
  const [sort, setSort] = useState<SortKey>("engagementRate");
  const [includeVideo, setIncludeVideo] = useState(true);
  const hasVideo = posts.some((p) => p.mediaType === "video");
  const hasNonVideo = posts.some((p) => p.mediaType !== "video");
  const shown = useMemo(() => {
    const list = posts.filter((p) => includeVideo || p.mediaType !== "video");
    const by: Record<SortKey, (a: OrganicPost, b: OrganicPost) => number> = {
      engagementRate: (a, b) => b.engagementRate - a.engagementRate,
      reach: (a, b) => views(b) - views(a),
      likes: (a, b) => b.likes - a.likes,
      comments: (a, b) => b.comments - a.comments,
      newest: (a, b) => b.publishedDate.localeCompare(a.publishedDate),
    };
    return [...list].sort(by[sort]);
  }, [posts, includeVideo, sort]);

  if (!report.organic.hasData && posts.length === 0) return null;

  const withViews = shown.filter((p) => views(p) > 0);
  const summary: KpiCardProps[] = [
    { family: "social", label: "Posts", value: num(shown.length), sub: `published in the ${report.dateRange.days}-day range` },
    ...(withViews.length > 0
      ? [{ family: "social" as const, label: "Typical reach", value: num(medianOf(withViews.map(views))), sub: "Median across posts", tip: "The middle post's reach or views, so one viral post does not skew it." }]
      : []),
    { family: "social", label: "Typical likes", value: num(medianOf(shown.map((p) => p.likes))), sub: "Median across posts" },
    { family: "social", label: "Average comments", value: meanOf(shown.map((p) => p.comments)).toFixed(1), sub: "Mean across posts" },
    ...(withViews.length > 0
      ? [{
          family: "social" as const,
          label: "Average engagement",
          value: `${meanOf(withViews.map((p) => p.engagementRate)).toFixed(1)}%`,
          sub: "Mean across posts · (likes + comments + shares + saves) ÷ reach",
          tip: "Each post's engagements divided by its views or reach, averaged across posts.",
        }]
      : []),
  ];

  // Views share by format; only meaningful when posts come in more than one format.
  const mix = Object.entries(
    shown.reduce<Record<string, number>>((acc, p) => {
      acc[p.mediaType] = (acc[p.mediaType] ?? 0) + views(p);
      return acc;
    }, {}),
  )
    .filter(([, v]) => v > 0)
    .map(([format, value]) => ({ format, name: FORMAT_LABEL[format] ?? format, value }));
  const mixTotal = mix.reduce((s, m) => s + m.value, 0);

  return (
    <Section
      title="Organic social"
      caption="Posts published in the range with their lifetime totals so far. Instagram counts reels as videos."
      actions={
        posts.length > 0 ? (
          <>
            {hasVideo && hasNonVideo && (
              <label className="inline-flex min-h-[44px] items-center gap-2 text-xs font-semibold">
                <input type="checkbox" checked={includeVideo} onChange={(e) => setIncludeVideo(e.target.checked)} />
                Include videos and reels
              </label>
            )}
            <label className="text-xs font-semibold" htmlFor="post-sort">
              Sort top by
            </label>
            <select id="post-sort" className="studio-input w-auto py-1 text-xs" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
              <option value="engagementRate">Engagement rate</option>
              <option value="reach">Reach or views</option>
              <option value="likes">Likes</option>
              <option value="comments">Comments</option>
              <option value="newest">Newest</option>
            </select>
          </>
        ) : undefined
      }
    >
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {report.organic.byChannel.map((o) => (
          <li key={o.channel} className="studio-sunken p-3">
            <p className="text-sm font-semibold">{channelLabel(o.channel)}</p>
            <p className="mt-1 font-mono-num text-xs" style={{ color: "var(--ink-secondary)" }}>
              {num(o.posts)} posts · {o.impressions > 0 ? `${num(o.impressions)} views · ` : ""}
              {o.engagementRate > 0 ? `${o.engagementRate.toFixed(2)}% engagement` : `${num(o.engagements)} engagements`}
            </p>
          </li>
        ))}
      </ul>

      {posts.length > 0 && (
        <>
          <ul className={`mt-4 grid gap-3 ${summary.length >= 5 ? "grid-cols-2 lg:grid-cols-5" : "grid-cols-2 lg:grid-cols-4"}`}>
            {summary.map((card) => (
              <KpiCard key={card.label} {...card} />
            ))}
          </ul>

          <div className={`mt-4 grid grid-cols-1 gap-4 ${mix.length > 1 ? "lg:grid-cols-4" : ""}`}>
            {mix.length > 1 && (
              <figure className="studio-sunken self-start p-3 lg:col-span-1">
                <figcaption className="kpi-label">Content mix (views share)</figcaption>
                <div className="h-44">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={mix} dataKey="value" nameKey="name" innerRadius="55%" outerRadius="85%" isAnimationActive={false} stroke="var(--bg-sunken)">
                        {mix.map((m) => (
                          <Cell key={m.format} fill={FORMAT_COLOR[m.format] ?? "var(--chart-5)"} />
                        ))}
                      </Pie>
                      <Tooltip content={<StudioChartTooltip valueFormatter={(v) => `${num(v)} (${((v / mixTotal) * 100).toFixed(0)}%)`} />} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <ul className="mt-1 space-y-0.5 text-xs">
                  {mix.map((m) => (
                    <li key={m.format} className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5">
                        <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: FORMAT_COLOR[m.format] ?? "var(--chart-5)" }} />
                        {m.name}
                      </span>
                      <span className="font-mono-num">{((m.value / mixTotal) * 100).toFixed(0)}%</span>
                    </li>
                  ))}
                </ul>
              </figure>
            )}
            <ul className={`grid grid-cols-2 gap-3 sm:grid-cols-3 ${mix.length > 1 ? "lg:col-span-3 xl:grid-cols-4" : "lg:grid-cols-5"}`}>
              {shown.slice(0, 20).map((p) => (
                <li key={p.creativeId}>
                  <PostCard post={p} onOpen={() => onOpen(postToCreative(p, report))} />
                </li>
              ))}
            </ul>
          </div>
          {shown.length > 20 && (
            <p className="mt-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
              Showing the top 20 of {shown.length} posts by the selected sort.
            </p>
          )}
        </>
      )}
    </Section>
  );
}

function PostCard({ post, onOpen }: { post: OrganicPost; onOpen: () => void }) {
  const fmt = FORMAT_LABEL[post.mediaType] ?? post.mediaType;
  const v = views(post);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex h-full w-full flex-col overflow-hidden rounded-lg border text-left"
      style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-sunken)" }}
      aria-label={`Open ${post.title}`}
    >
      <div className="relative aspect-square w-full" style={{ backgroundColor: "var(--bg-canvas)" }}>
        {post.thumbUrl ? (
          <img src={post.thumbUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
        ) : (
          <span className="flex h-full w-full items-center justify-center" style={{ color: "var(--ink-secondary)" }}>
            <ImageSquare size={28} aria-hidden="true" />
          </span>
        )}
        {post.mediaType === "video" && (
          <span className="absolute right-1.5 bottom-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full" style={{ backgroundColor: "rgba(0,0,0,0.6)", color: "#fff" }}>
            <Play size={12} weight="fill" aria-hidden="true" />
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col p-2.5">
        <div className="flex items-center justify-between gap-2 text-[11px] font-bold tracking-wide uppercase" style={{ color: "var(--ink-secondary)" }}>
          <span>{shortDate(post.publishedDate)}</span>
          <span>{fmt}</span>
        </div>
        <dl className="mt-1.5 grid min-w-0 grid-cols-2 gap-x-2 gap-y-1 text-[11px] [overflow-wrap:anywhere]">
          <div>
            <dt className="uppercase" style={{ color: "var(--ink-secondary)" }}>
              {post.impressions > 0 ? "Views" : "Reach"}
            </dt>
            <dd className="font-mono-num font-semibold">{v > 0 ? num(v) : "n/a"}</dd>
          </div>
          <div>
            <dt className="uppercase" style={{ color: "var(--ink-secondary)" }}>
              Likes
            </dt>
            <dd className="font-mono-num font-semibold">{num(post.likes)}</dd>
          </div>
          <div>
            <dt className="uppercase" style={{ color: "var(--ink-secondary)" }}>
              Comments
            </dt>
            <dd className="font-mono-num font-semibold">{num(post.comments)}</dd>
          </div>
          <div>
            <dt className="uppercase" style={{ color: "var(--ink-secondary)" }}>
              <abbr title="Engagement rate" className="no-underline">
                Eng. rate
              </abbr>
            </dt>
            <dd className="font-mono-num font-semibold">{v > 0 ? `${post.engagementRate.toFixed(1)}%` : "n/a"}</dd>
          </div>
        </dl>
        {post.caption && (
          <p className="mt-1.5 line-clamp-2 text-[11px] leading-snug" style={{ color: "var(--ink-secondary)" }}>
            {post.caption}
          </p>
        )}
      </div>
    </button>
  );
}
