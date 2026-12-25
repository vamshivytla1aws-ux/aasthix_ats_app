import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DASHBOARD_THEME_INIT_SCRIPT,
  DASHBOARD_THEME_STORAGE_KEY,
  dashboardThemeLabel,
  normalizeDashboardThemeMode,
  resolveDashboardThemeIsDark,
} from "@/lib/dashboardTheme";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Dashboard Dark Mode", () => {
  it("normalizes and resolves light, dark, and auto theme modes cleanly", () => {
    expect(normalizeDashboardThemeMode("dark")).toBe("dark");
    expect(normalizeDashboardThemeMode("auto")).toBe("auto");
    expect(normalizeDashboardThemeMode("light")).toBe("light");
    expect(normalizeDashboardThemeMode("unknown")).toBe("light");
    expect(normalizeDashboardThemeMode(null)).toBe("light");

    expect(resolveDashboardThemeIsDark("light", true)).toBe(false);
    expect(resolveDashboardThemeIsDark("dark", false)).toBe(true);
    expect(resolveDashboardThemeIsDark("auto", true)).toBe(true);
    expect(resolveDashboardThemeIsDark("auto", false)).toBe(false);

    expect(dashboardThemeLabel("light")).toBe("Light mode");
    expect(dashboardThemeLabel("dark")).toBe("Dark mode");
    expect(dashboardThemeLabel("auto")).toBe("System theme");
  });

  it("provides a valid pre-paint init script keyed to DASHBOARD_THEME_STORAGE_KEY", () => {
    expect(DASHBOARD_THEME_INIT_SCRIPT).toContain(DASHBOARD_THEME_STORAGE_KEY);
    expect(DASHBOARD_THEME_INIT_SCRIPT).toContain("prefers-color-scheme: dark");
    expect(DASHBOARD_THEME_INIT_SCRIPT).toContain('r.classList.add("dark")');
    expect(DASHBOARD_THEME_INIT_SCRIPT).toContain('r.classList.remove("dark")');
    expect(() => new Function(DASHBOARD_THEME_INIT_SCRIPT)).not.toThrow();
  });

  it("wires DashboardThemeProvider, anti-flash script, navbar toggle, and Settings picker", () => {
    const provider = read("components/DashboardThemeProvider.tsx");
    expect(provider).toContain("setMode");
    expect(provider).toContain("cycleTheme");
    expect(provider).toContain("prefers-color-scheme: dark");
    expect(provider).not.toContain('const effectiveDark = useMemo(() => false, []);');

    const layout = read("app/layout.tsx");
    expect(layout).toContain("DASHBOARD_THEME_INIT_SCRIPT");
    expect(layout).toContain("suppressHydrationWarning");

    expect(read("components/MegaMenuNavbar.tsx")).toContain("ThemeToggleButton");
    expect(read("components/hrms/EmployeeNavbar.tsx")).toContain("ThemeToggleButton");

    const settings = read("app/(dashboard)/settings/page.tsx");
    expect(settings).toContain("useDashboardTheme");
    expect(settings).not.toContain("Auto and dark themes are disabled.");
  });

  it("uses neutral obsidian dark tokens with :where() specificity and isolates careers/chat/print", () => {
    const css = read("app/globals.css");
    expect(css).toContain("--ats-bg-page: #0b0f14;");
    expect(css).toContain("--ats-bg-elevated: #121821;");
    expect(css).toContain("--ats-primary-text: #2dd4bf;");
    expect(css).not.toContain("--ats-bg-elevated: #0d2120;");
    expect(css).toContain("html.dark :where(");
    expect(css).toContain(":not(.careers-theme *");
    expect(css).toContain("[data-chat-theme]");
    expect(css).toContain("color-scheme: light !important;");
    // Pseudo-classes MUST stay outside :where() so specificity (0,2,1)/(0,3,1) beats Tailwind's (0,2,0)/(0,3,0)
    expect(css).toContain("):nth-child(odd)");
    expect(css).toContain("):hover");
    expect(css).toContain("):focus");
    expect(css).toContain("):disabled");
    expect(css).toContain("html.dark .group:hover :where(");
    expect(css).toContain(".odd\\:bg-\\[\\#f5f7f6\\]\\/40");
    expect(css).toContain(".hover\\:bg-slate-50\\/80");
    expect(css).toContain(".hover\\:bg-teal-50\\/40");
    expect(css).toContain(".hover\\:bg-\\[\\#f5f7f6\\]");
    expect(css).toContain(".focus\\:bg-white");
    expect(css).toContain(".group-hover\\:bg-slate-50\\/80");
    expect(css).toContain(".bg-teal-50\\/40");
    expect(css).not.toContain(".odd\\:bg-\\[\\#f5f7f6\\]\\/40:nth-child(odd)");
    expect(css).not.toContain(".hover\\:bg-slate-50\\/80:hover");
    expect(css).not.toContain(".hover\\:bg-teal-50\\/40:hover");
  });
});
