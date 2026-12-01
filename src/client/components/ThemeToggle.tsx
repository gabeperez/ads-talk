import { Desktop, Moon, Sun } from "@phosphor-icons/react";
import { useTheme, type ThemePref } from "../lib/theme.tsx";

export function ThemeToggle() {
  const { pref, setPref } = useTheme();
  const options: Array<{ id: ThemePref; label: string; icon: typeof Sun }> = [
    { id: "light", label: "Light theme", icon: Sun },
    { id: "system", label: "System theme", icon: Desktop },
    { id: "dark", label: "Dark theme", icon: Moon },
  ];

  return (
    <div
      role="group"
      aria-label="Color theme"
      className="inline-flex items-center rounded-md border p-0.5"
      style={{ borderColor: "var(--border-control)", backgroundColor: "var(--bg-sunken)" }}
    >
      {options.map(({ id, label, icon: Icon }) => {
        const active = pref === id;
        return (
          <button
            key={id}
            type="button"
            aria-label={label}
            aria-pressed={active}
            onClick={() => setPref(id)}
            className="inline-flex h-9 w-9 items-center justify-center rounded"
            style={{
              backgroundColor: active ? "var(--bg-surface)" : "transparent",
              color: active ? "var(--ink-primary)" : "var(--ink-secondary)",
            }}
          >
            <Icon size={16} weight={active ? "fill" : "regular"} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
