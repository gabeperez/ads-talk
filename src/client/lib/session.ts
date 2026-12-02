import type { WorkspaceSummary } from "./api.ts";

const LAST_WS_KEY = "adstalk_last_workspace";

// Per-browser convenience only: which workspace to open when someone lands on the site.
export function rememberWorkspace(wsId: string): void {
  try {
    localStorage.setItem(LAST_WS_KEY, wsId);
  } catch {
    // Storage can be blocked (private mode); falling back to the first workspace is fine.
  }
}

export function homePathFor(workspaces: WorkspaceSummary[]): string {
  let last: string | null = null;
  try {
    last = localStorage.getItem(LAST_WS_KEY);
  } catch {
    last = null;
  }
  const ws = workspaces.find((w) => w.id === last) ?? workspaces[0];
  return ws ? `/w/${ws.id}/overview` : "/account";
}

// Only same-site paths: "/x" is allowed, "//evil.example" and "/\\evil.example" are not.
export function safeNextPath(search: string): string | null {
  const next = new URLSearchParams(search).get("next");
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return null;
  return next;
}

export function loginPathFor(location: { pathname: string; search: string }): string {
  const next = `${location.pathname}${location.search}`;
  return next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`;
}
