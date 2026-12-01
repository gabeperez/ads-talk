import { formatMoney } from "../lib/api.ts";

interface TooltipPayloadItem {
  name?: string;
  value?: number;
  color?: string;
}

export function StudioChartTooltip({
  active,
  payload,
  label,
  currency = "USD",
  valueFormatter,
}: {
  active?: boolean;
  payload?: TooltipPayloadItem[];
  label?: string;
  currency?: string;
  valueFormatter?: (value: number, name: string) => string;
}) {
  if (!active || !payload || payload.length === 0) return null;

  const formatValue = (val: number, name: string) => {
    if (valueFormatter) return valueFormatter(val, name);
    const key = name.toLowerCase();
    if (key.includes("roas") || key.includes("mer")) return `${val}x`;
    if (key.includes("ctr") || key.includes("rate")) return `${val}%`;
    if (key.includes("conversion") || key.includes("click") || key.includes("impression")) {
      return val.toLocaleString();
    }
    return formatMoney(val, currency);
  };

  return (
    <div
      className="rounded-lg border px-3.5 py-2.5 text-xs"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-control)",
        color: "var(--ink-primary)",
        boxShadow: "var(--overlay-shadow)",
      }}
    >
      <p className="mb-1.5 font-mono-num font-semibold" style={{ color: "var(--ink-secondary)" }}>
        {label}
      </p>
      <ul className="space-y-1">
        {payload.map((entry, idx) => (
          <li key={`${entry.name}-${idx}`} className="flex items-center justify-between gap-4 font-mono-num">
            <span className="flex items-center gap-1.5 capitalize">
              <span
                className="inline-block h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: entry.color || "var(--brand-teal)" }}
                aria-hidden="true"
              />
              {entry.name}
            </span>
            <span className="font-semibold">
              {typeof entry.value === "number" ? formatValue(entry.value, entry.name || "") : entry.value}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
