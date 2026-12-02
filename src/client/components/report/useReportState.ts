import { useCallback, useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import type { ReportPreset, ReportQuery } from "../../../core/report-types.ts";

export const PRESETS: Array<{ id: Exclude<ReportPreset, "custom">; label: string; days?: number }> = [
  { id: "7d", label: "7D", days: 7 },
  { id: "14d", label: "14D", days: 14 },
  { id: "30d", label: "30D", days: 30 },
  { id: "90d", label: "90D", days: 90 },
  { id: "mtd", label: "MTD" },
  { id: "ytd", label: "YTD" },
  { id: "365d", label: "365D", days: 365 },
];

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function minusDays(iso: string, n: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
}

export function presetRange(preset: Exclude<ReportPreset, "custom">, end = todayIso()): { startDate: string; endDate: string } {
  if (preset === "mtd") return { startDate: `${end.slice(0, 7)}-01`, endDate: end };
  if (preset === "ytd") return { startDate: `${end.slice(0, 4)}-01-01`, endDate: end };
  const days = PRESETS.find((p) => p.id === preset)?.days ?? 30;
  return { startDate: minusDays(end, days - 1), endDate: end };
}

function list(v: string | null): string[] {
  return (v || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface ReportState {
  preset: ReportPreset;
  query: ReportQuery;
  setPreset: (p: Exclude<ReportPreset, "custom">) => void;
  setCustomRange: (startDate: string, endDate: string) => void;
  setCompare: (on: boolean) => void;
  setAccounts: (ids: string[]) => void;
  setCampaigns: (ids: string[]) => void;
  setChannels: (ids: string[]) => void;
  setBrands: (ids: string[]) => void;
}

// All report selections live in the URL so any view can be bookmarked or shared:
// ?p=30d | ?from=&to= , &brand=, &acc=, &cmp=, &ch=, &cmpare=0
export function useReportState(layoutDays: number, setLayoutDays: (d: number) => void): ReportState {
  const [params, setParams] = useSearchParams();

  const from = params.get("from");
  const to = params.get("to");
  const rawPreset = params.get("p");
  const isCustom = Boolean(from && to && ISO.test(from) && ISO.test(to) && from <= to);
  const preset: ReportPreset = isCustom
    ? "custom"
    : PRESETS.some((p) => p.id === rawPreset)
      ? (rawPreset as ReportPreset)
      : (PRESETS.find((p) => p.days === layoutDays)?.id ?? "30d");

  const brandKey = params.get("brand") || "";
  const accountKey = params.get("acc") || "";
  const campaignKey = params.get("cmp") || "";
  const channelKey = params.get("ch") || "";
  const compareOff = params.get("cmpare") === "0";

  const query = useMemo<ReportQuery>(() => {
    const range = preset === "custom" ? { startDate: from!, endDate: to! } : presetRange(preset);
    return {
      ...range,
      compare: compareOff ? "none" : "previous",
      accountIds: list(accountKey),
      campaignIds: list(campaignKey),
      channels: list(channelKey),
      brandIds: list(brandKey),
    };
  }, [preset, from, to, compareOff, brandKey, accountKey, campaignKey, channelKey]);

  const update = useCallback(
    (mut: (p: URLSearchParams) => void) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          mut(next);
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  // Keep the header's global day selector and the URL preset in agreement.
  const lastLayoutDays = useRef(layoutDays);
  useEffect(() => {
    if (lastLayoutDays.current === layoutDays) return;
    lastLayoutDays.current = layoutDays;
    const match = PRESETS.find((p) => p.days === layoutDays);
    if (match && match.id !== preset) {
      update((p) => {
        p.set("p", match.id);
        p.delete("from");
        p.delete("to");
      });
    }
  }, [layoutDays, preset, update]);

  const setPreset = useCallback(
    (id: Exclude<ReportPreset, "custom">) => {
      update((p) => {
        p.set("p", id);
        p.delete("from");
        p.delete("to");
      });
      const days = PRESETS.find((x) => x.id === id)?.days;
      if (days && days !== layoutDays) {
        lastLayoutDays.current = days;
        setLayoutDays(days);
      }
    },
    [update, layoutDays, setLayoutDays],
  );

  const setCustomRange = useCallback(
    (startDate: string, endDate: string) => {
      if (!ISO.test(startDate) || !ISO.test(endDate)) return;
      const [a, b] = startDate <= endDate ? [startDate, endDate] : [endDate, startDate];
      update((p) => {
        p.delete("p");
        p.set("from", a);
        p.set("to", b);
      });
    },
    [update],
  );

  const setList = useCallback(
    (key: string, ids: string[]) =>
      update((p) => {
        if (ids.length > 0) p.set(key, ids.join(","));
        else p.delete(key);
      }),
    [update],
  );

  return {
    preset,
    query,
    setPreset,
    setCustomRange,
    setCompare: (on) => update((p) => (on ? p.delete("cmpare") : p.set("cmpare", "0"))),
    setAccounts: (ids) =>
      update((p) => {
        if (ids.length > 0) p.set("acc", ids.join(","));
        else p.delete("acc");
        // Campaigns belong to accounts; a new account scope starts from all of its campaigns.
        p.delete("cmp");
      }),
    setCampaigns: (ids) => setList("cmp", ids),
    setChannels: (ids) => setList("ch", ids),
    setBrands: (ids) =>
      update((p) => {
        if (ids.length > 0) p.set("brand", ids.join(","));
        else p.delete("brand");
        // A new brand scope starts from all of its accounts and campaigns.
        p.delete("acc");
        p.delete("cmp");
      }),
  };
}

export function reportQueryString(q: ReportQuery): string {
  const qs = new URLSearchParams({ startDate: q.startDate, endDate: q.endDate, compare: q.compare });
  if (q.accountIds?.length) qs.set("accountIds", q.accountIds.join(","));
  if (q.campaignIds?.length) qs.set("campaignIds", q.campaignIds.join(","));
  if (q.channels?.length) qs.set("channels", q.channels.join(","));
  if (q.brandIds?.length) qs.set("brandIds", q.brandIds.join(","));
  return qs.toString();
}
