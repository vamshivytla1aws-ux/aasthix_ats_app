"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { employeeModules } from "@/lib/hrms/selfService";
import { UI } from "@/lib/ui";
import { useAuthSession } from "@/lib/useAuthSession";
import { clearGlobalSearchRecent } from "@/components/GlobalHeaderSearch";
import ThemeToggleButton from "@/components/ThemeToggleButton";

export default function EmployeeNavbar({ name, permissions }: { name: string | null; permissions: Record<string, boolean> }) {
  const pathname = usePathname();
  const { data: me } = useAuthSession();
  async function logout() {
    clearGlobalSearchRecent();
    const response = await fetch("/api/auth/logout", { method: "POST" });
    if (response.ok) window.location.assign("/employee/login");
  }
  return (
    <header className="border-b border-[var(--ats-border)] bg-[var(--ats-bg-elevated)]">
      <div className="ats-page-inner px-4 py-4 sm:px-6">
        <div className="flex items-center justify-between gap-3">
          <Link href="/hrms" className="text-lg font-semibold">AASTHIX · My HRMS</Link>
          <div className="flex items-center gap-3">
            <span className="hidden text-sm sm:block">{me?.user?.full_name || name}</span>
            <ThemeToggleButton variant="surface" />
            <button type="button" onClick={() => void logout()} className={UI.secondaryButton}>Sign out</button>
          </div>
        </div>
        <nav aria-label="Employee navigation" className="mt-4 flex gap-2 overflow-x-auto pb-1">
          {(() => {
            const seen = new Set<string>();
            return employeeModules(me?.permissions || permissions).flatMap((item) => {
              const baseHref = item.href.split("#")[0];
              if (seen.has(baseHref)) return [];
              seen.add(baseHref);
              const label = baseHref === "/hrms/my-records" ? "My Records" : item.title;
              return [
                <Link
                  key={baseHref}
                  href={baseHref}
                  aria-current={pathname === baseHref ? "page" : undefined}
                  className={`whitespace-nowrap rounded-lg px-3 py-2 text-sm ${
                    pathname === baseHref ? "bg-[#0f766e] text-white" : "text-[var(--ats-text)] hover:bg-[var(--ats-selection)]"
                  }`}
                >
                  {label}
                </Link>,
              ];
            });
          })()}
        </nav>
      </div>
    </header>
  );
}
