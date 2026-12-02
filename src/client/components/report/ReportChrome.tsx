import {
  CalendarBlank,
  ChartBar,
  ChartLineUp,
  Clock,
  Globe,
  ImageSquare,
  Megaphone,
  Rows,
  SquaresFour,
  UsersThree,
  Funnel as FunnelIcon,
  Heart,
} from "@phosphor-icons/react";
import { type ComponentType, useEffect, useState } from "react";
import type { ReportResponse } from "../../../core/report-types.ts";
import { DEEP_LOOKBACK_DAYS, DEEP_SYNC_UTC_HOUR, HOURLY_LOOKBACK_DAYS, SYNC_CRON_DESCRIPTION } from "../../../core/sync-schedule.ts";
import { channelLabel, rangeLabel, relativeTime } from "./format.ts";

export interface NavItem {
  id: string;
  label: string;
  icon: ComponentType<{ size?: number; "aria-hidden"?: boolean | "true" }>;
}

export const SECTION_ICONS = {
  summary: SquaresFour,
  trend: ChartLineUp,
  funnel: FunnelIcon,
  campaigns: Megaphone,
  creatives: ImageSquare,
  audience: UsersThree,
  timing: Clock,
  web: Globe,
  social: Heart,
  insights: ChartBar,
  daily: Rows,
} as const;

// Floating jump links for the long report (desktop only). The current section is the one
// nearest the top of the viewport.
export function SectionNav({ items }: { items: NavItem[] }) {
  const [current, setCurrent] = useState<string | null>(items[0]?.id ?? null);
  useEffect(() => {
    const els = items.map((i) => document.getElementById(i.id)).filter((e): e is HTMLElement => Boolean(e));
    if (els.length === 0 || typeof IntersectionObserver === "undefined") return;
    const visible = new Map<string, number>();
    const obs = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) visible.set(e.target.id, e.boundingClientRect.top);
          else visible.delete(e.target.id);
        }
        const top = [...visible.entries()].sort((a, b) => a[1] - b[1])[0];
        if (top) setCurrent(top[0]);
      },
      { rootMargin: "-15% 0px -55% 0px" },
    );
    for (const el of els) obs.observe(el);
    return () => obs.disconnect();
    // Re-observe only when the set of sections changes, not on every render.
  }, [items.map((i) => i.id).join("|")]);

  if (items.length < 3) return null;
  return (
    <nav aria-label="Report sections" className="float-ui no-print fixed top-1/2 right-3 z-30 hidden -translate-y-1/2 xl:block">
      <ul className="flex flex-col gap-1">
        {items.map((item) => {
          const Icon = item.icon;
          const active = current === item.id;
          return (
            <li key={item.id}>
              <a
                href={`#${item.id}`}
                aria-current={active ? "location" : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  document.getElementById(item.id)?.scrollIntoView({ behavior: "smooth", block: "start" });
                  setCurrent(item.id);
                }}
                className="group flex min-h-[44px] items-center justify-end gap-2 rounded-lg border px-2.5 text-xs font-semibold"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: active ? "var(--brand-teal)" : "var(--border-subtle)",
                  color: active ? "var(--brand-teal)" : "var(--ink-secondary)",
                }}
              >
                <span className="hidden whitespace-nowrap group-hover:inline group-focus-visible:inline">{item.label}</span>
                <Icon size={16} aria-hidden="true" />
                <span className="sr-only">{item.label}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

// Shows the selected dates once the controls have scrolled away; selecting it returns to them.
export function DatePill({ startDate, endDate, anchorId }: { startDate: string; endDate: string; anchorId: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const el = document.getElementById(anchorId);
    if (!el || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(([e]) => setShow(!e?.isIntersecting), { threshold: 0 });
    obs.observe(el);
    return () => obs.disconnect();
  }, [anchorId]);
  if (!show) return null;
  return (
    <button
      type="button"
      onClick={() => document.getElementById(anchorId)?.scrollIntoView({ behavior: "smooth", block: "start" })}
      className="float-ui no-print fixed right-4 bottom-24 z-30 inline-flex min-h-[44px] items-center gap-2 rounded-full border px-3.5 text-xs font-semibold sm:bottom-6"
      style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-control)", boxShadow: "var(--overlay-shadow)", color: "var(--ink-primary)" }}
      aria-label={`Showing ${rangeLabel(startDate, endDate)}. Go to the date controls.`}
    >
      <CalendarBlank size={15} aria-hidden="true" />
      {rangeLabel(startDate, endDate)}
    </button>
  );
}

// Where the numbers come from and how often they refresh, stated from the scheduler's constants.
export function DataFooter({ report }: { report: ReportResponse }) {
  const channels = new Set<string>();
  for (const c of report.byChannel) channels.add(c.channel);
  for (const o of report.organic.byChannel) channels.add(o.channel);
  if (report.web.hasData) channels.add("ga4");
  const sources = [...channels].map(channelLabel).sort();
  const synced = report.freshness.oldestSyncAt;
  return (
    <footer className="border-t pt-4 text-center text-xs leading-relaxed" style={{ borderColor: "var(--border-subtle)", color: "var(--ink-secondary)" }}>
      <p>Data: {sources.length > 0 ? sources.join(" · ") : "no sources in this selection"}.</p>
      <p>
        Connected platforms sync {SYNC_CRON_DESCRIPTION} (the last {HOURLY_LOOKBACK_DAYS} days) and re-pull the last {DEEP_LOOKBACK_DAYS} days once a day at{" "}
        {String(DEEP_SYNC_UTC_HOUR).padStart(2, "0")}:00 UTC to pick up late conversions. CSV uploads update when a file arrives.
        {synced ? ` Least recently synced account in this selection: ${relativeTime(synced)}.` : ""}
      </p>
    </footer>
  );
}
