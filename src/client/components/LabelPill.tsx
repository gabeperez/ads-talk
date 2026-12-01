import type { WorkspaceLabel } from "../lib/api.ts";

const TONE_STYLES: Record<WorkspaceLabel["tone"], { bg: string; fg: string; border: string }> = {
  teal: { bg: "var(--brand-teal-tint)", fg: "var(--brand-teal)", border: "var(--brand-teal)" },
  orange: { bg: "var(--accent-orange-tint)", fg: "var(--accent-orange)", border: "var(--accent-orange)" },
  stone: { bg: "var(--bg-sunken)", fg: "var(--ink-secondary)", border: "var(--border-control)" },
  ochre: { bg: "var(--status-warning-tint)", fg: "var(--status-warning)", border: "var(--status-warning)" },
  plum: { bg: "var(--bg-sunken)", fg: "var(--chart-4)", border: "var(--chart-4)" },
};

export function LabelPill({ label }: { label: WorkspaceLabel }) {
  const s = TONE_STYLES[label.tone] || TONE_STYLES.teal;
  return (
    <span
      className="label-pill"
      style={{
        backgroundColor: s.bg,
        color: s.fg,
        border: `1px solid ${s.border}`,
      }}
    >
      {label.name}
    </span>
  );
}
