import React, { createContext, useContext, useEffect, useState } from "react";

export type ThemePref = "system" | "light" | "dark";

interface ThemeContextValue {
  pref: ThemePref;
  resolved: "light" | "dark";
  setPref: (next: ThemePref) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  pref: "system",
  resolved: "light",
  setPref: () => {},
});

function resolveTheme(pref: ThemePref): "light" | "dark" {
  if (pref === "light" || pref === "dark") return pref;
  if (typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [pref, setPrefState] = useState<ThemePref>(() => {
    try {
      const saved = localStorage.getItem("adstalk_theme");
      if (saved === "light" || saved === "dark" || saved === "system") return saved;
    } catch {
      // ignore storage errors
    }
    return "system";
  });

  const [resolved, setResolved] = useState<"light" | "dark">(() => resolveTheme(pref));

  useEffect(() => {
    const apply = () => {
      const next = resolveTheme(pref);
      setResolved(next);
      document.documentElement.dataset.theme = next;
    };
    apply();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [pref]);

  const setPref = (next: ThemePref) => {
    setPrefState(next);
    try {
      localStorage.setItem("adstalk_theme", next);
    } catch {
      // ignore storage errors
    }
  };

  return (
    <ThemeContext.Provider value={{ pref, resolved, setPref }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
