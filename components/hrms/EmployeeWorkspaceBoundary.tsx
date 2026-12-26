"use client";

import React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useAuthSession } from "@/lib/useAuthSession";
import { canOpenEmployeePage } from "@/lib/hrms/selfService";
import { UI } from "@/lib/ui";

const RECRUITER_RESTRICTED_RULES: Array<{ prefix: string; permission: string }> = [
  { prefix: "/clients", permission: "vendors.view" },
  { prefix: "/vendors", permission: "vendors.view" },
  { prefix: "/finance", permission: "finance.view" },
  { prefix: "/analytics", permission: "analytics.view" },
  { prefix: "/audit", permission: "audit.view" },
  { prefix: "/screening", permission: "more_modules.view" },
  { prefix: "/activity-center", permission: "more_modules.view" },
  { prefix: "/roadmap", permission: "more_modules.view" },
  { prefix: "/training/manage", permission: "more_modules.view" },
  { prefix: "/recruiter/copilot", permission: "more_modules.view" },
  { prefix: "/recruiter/workload", permission: "more_modules.view" },
  { prefix: "/governance", permission: "more_modules.view" },
  { prefix: "/usage", permission: "more_modules.view" },
  { prefix: "/admin", permission: "access_control.manage" },
  { prefix: "/settings", permission: "settings.view" },
  { prefix: "/hrms/employees", permission: "employee_directory.view_all" },
  { prefix: "/hrms/payroll", permission: "payroll.run" },
  { prefix: "/hrms/ctc", permission: "salary.manage" },
  { prefix: "/hrms/documents", permission: "documents.view_all" },
  { prefix: "/hrms/attendance-rules", permission: "attendance_rules.manage" },
  { prefix: "/hrms/onboarding-exit", permission: "onboarding_exit.view_all" },
  { prefix: "/hrms/performance", permission: "performance.view_all" },
  { prefix: "/hrms/approvals", permission: "employee_directory.view_all" },
  { prefix: "/hrms/invoices", permission: "finance.view" },
];

function isRecruiterPathBlocked(pathname: string, permissions: Record<string, boolean>): boolean {
  for (const rule of RECRUITER_RESTRICTED_RULES) {
    if (pathname === rule.prefix || pathname.startsWith(`${rule.prefix}/`)) {
      return permissions[rule.permission] !== true;
    }
  }
  return false;
}

export default function EmployeeWorkspaceBoundary({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { data: me, error } = useAuthSession();
  const role = String(me?.user?.role || "").toLowerCase();
  const employee = role === "employee";
  const recruiter = role === "recruiter";

  React.useEffect(() => {
    if (employee && pathname === "/dashboard") router.replace("/hrms");
  }, [employee, pathname, router]);

  if (!me) {
    return (
      <p className="p-4 text-sm">
        {error ? "Unable to load your access. Please sign in again." : "Loading your workspace…"}
      </p>
    );
  }
  if (employee && pathname === "/dashboard") return <p className="p-4">Opening My HRMS…</p>;
  if (employee && !canOpenEmployeePage(pathname, me.permissions || {})) {
    return (
      <div className={UI.card + " p-6"}>
        <h1 className="font-semibold">This area is not available with your employee access.</h1>
        <p className="mt-2 text-sm">Contact HR if you need access to another HRMS feature.</p>
        <Link href="/hrms" className={UI.primaryButton + " mt-4 inline-block"}>
          Back to My HRMS
        </Link>
      </div>
    );
  }
  if (recruiter && isRecruiterPathBlocked(pathname, me.permissions || {})) {
    return (
      <div className={UI.card + " p-6"}>
        <h1 className="font-semibold">This module is restricted for your Recruiter access.</h1>
        <p className="mt-2 text-sm text-[var(--ats-text-muted)]">
          Clients, Finance, More modules, and HRMS administration are limited to Admins and Workspace Owners.
          You still have full access to your own profile, documents, and payslips in My HRMS.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link href="/dashboard" className={UI.primaryButton + " inline-block"}>
            Back to Home
          </Link>
          <Link href="/hrms" className={UI.secondaryButton + " inline-block"}>
            Open My HRMS
          </Link>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}
