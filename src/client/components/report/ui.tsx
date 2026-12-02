import { Info, X } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useId, useRef } from "react";

export function Sparkline({
  values,
  width = 96,
  height = 28,
  color = "var(--chart-1)",
  label,
}: {
  values: number[];
  width?: number;
  height?: number;
  color?: string;
  label?: string;
}) {
  if (values.length < 2 || values.every((v) => v === 0)) {
    return <span aria-hidden="true" style={{ display: "inline-block", width, height }} />;
  }
  const max = Math.max(...values);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const step = width / (values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(1)}`);
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className="shrink-0"
      style={{ maxWidth: "100%", height: "auto" }}
    >
      <polyline points={pts.join(" ")} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}

export function Section({
  id,
  title,
  caption,
  actions,
  children,
  className = "",
}: {
  id?: string;
  title: string;
  caption?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const headingId = useId();
  return (
    <section id={id} aria-labelledby={headingId} className={`studio-surface report-section p-4 sm:p-5 ${className}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 id={headingId} className="font-display text-lg font-medium">
            {title}
          </h2>
          {caption && (
            <p className="mt-0.5 text-xs leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
              {caption}
            </p>
          )}
        </div>
        {actions && <div className="no-print flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

export function SegTabs<T extends string>({
  label,
  value,
  options,
  onChange,
  size = "sm",
}: {
  label: string;
  value: T;
  options: Array<{ id: T; label: string }>;
  onChange: (v: T) => void;
  size?: "sm" | "md";
}) {
  return (
    <div role="tablist" aria-label={label} className="studio-sunken inline-flex flex-wrap gap-0.5 p-0.5">
      {options.map((o) => {
        const active = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(o.id)}
            className={`rounded-md font-semibold transition-colors ${size === "md" ? "min-h-[44px] px-3 text-sm" : "min-h-[36px] px-2.5 text-xs"}`}
            style={{
              backgroundColor: active ? "var(--bg-surface)" : "transparent",
              color: active ? "var(--brand-teal)" : "var(--ink-secondary)",
              boxShadow: active ? "0 0 0 1px var(--border-subtle)" : undefined,
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

// Small "i" button with a definition. Uses title plus a visually hidden description so
// screen readers and touch users both get the text.
export function InfoTip({ text }: { text: string }) {
  return (
    <span className="inline-flex align-middle" title={text}>
      <Info size={13} aria-hidden="true" style={{ color: "var(--ink-secondary)" }} />
      <span className="sr-only">{text}</span>
    </span>
  );
}

export function Modal({
  open,
  title,
  onClose,
  children,
  wide = false,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={headingId}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className={`m-auto w-[calc(100%-1.5rem)] rounded-xl border p-0 backdrop:bg-black/50 ${wide ? "max-w-5xl" : "max-w-2xl"}`}
      style={{
        backgroundColor: "var(--bg-surface)",
        color: "var(--ink-primary)",
        borderColor: "var(--border-subtle)",
        boxShadow: "var(--overlay-shadow)",
        maxHeight: "calc(100dvh - 2rem)",
      }}
    >
      {open && (
        <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
          <div
            className="flex items-start justify-between gap-3 border-b px-4 py-3 sm:px-5"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <h2 id={headingId} className="font-display min-w-0 text-lg font-medium break-words">
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md"
              aria-label="Close"
              style={{ color: "var(--ink-secondary)" }}
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>
          <div className="overflow-y-auto px-4 py-4 sm:px-5">{children}</div>
        </div>
      )}
    </dialog>
  );
}

export function StatTile({
  label,
  value,
  sub,
  tip,
}: {
  label: string;
  value: string;
  sub?: ReactNode;
  tip?: string;
}) {
  return (
    <div className="studio-sunken p-3">
      <p className="flex items-center gap-1 text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>
        {label}
        {tip && <InfoTip text={tip} />}
      </p>
      <p className="mt-1 font-mono-num text-lg font-medium">{value}</p>
      {sub && (
        <p className="mt-0.5 text-xs" style={{ color: "var(--ink-secondary)" }}>
          {sub}
        </p>
      )}
    </div>
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return (
    <p className="py-6 text-center text-sm" style={{ color: "var(--ink-secondary)" }}>
      {children}
    </p>
  );
}

export function ChannelChip({ label }: { label: string }) {
  return (
    <span
      className="label-pill"
      style={{ backgroundColor: "var(--bg-sunken)", color: "var(--ink-secondary)", border: "1px solid var(--border-subtle)" }}
    >
      {label}
    </span>
  );
}
