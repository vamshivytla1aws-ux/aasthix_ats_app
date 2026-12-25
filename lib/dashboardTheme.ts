export type DashboardThemeMode = "auto" | "light" | "dark";

export const DASHBOARD_THEME_STORAGE_KEY = "ats-dashboard-theme";

export function normalizeDashboardThemeMode(raw: unknown): DashboardThemeMode {
  return raw === "dark" || raw === "auto" || raw === "light" ? raw : "light";
}

export function resolveDashboardThemeIsDark(mode: DashboardThemeMode, prefersDark: boolean): boolean {
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return prefersDark;
}

export function dashboardThemeLabel(mode: DashboardThemeMode): string {
  if (mode === "dark") return "Dark mode";
  if (mode === "auto") return "System theme";
  return "Light mode";
}

/**
 * Blocking pre-paint script injected in <head> so returning dark-mode users
 * never experience a white flash before React hydrates.
 */
export const DASHBOARD_THEME_INIT_SCRIPT = `(function(){try{var k=${JSON.stringify(
  DASHBOARD_THEME_STORAGE_KEY
)};var m=localStorage.getItem(k);var p=window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches;var d=m==="dark"||(m==="auto"&&p);var r=document.documentElement;if(d){r.classList.add("dark");r.dataset.theme="dark";}else{r.classList.remove("dark");r.dataset.theme="light";}}catch(e){}})();`;
