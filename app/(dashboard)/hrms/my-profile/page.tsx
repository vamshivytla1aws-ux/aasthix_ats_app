"use client";

import useSWR, { useSWRConfig } from "swr";
import AccessGate from "@/components/AccessGate";
import ModulePageFrame from "@/components/enterprise/ModulePageFrame";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";
import CorrectionRequests from "@/components/hrms/CorrectionRequests";
import EditOwnPayslipDetails from "@/components/hrms/EditOwnPayslipDetails";
import type { MaskedPayslipDetails } from "@/lib/hrms/payslipDetails";
import Link from "next/link";

type SelfProfile = {
  id: number;
  employee_code: string;
  full_name: string;
  email: string;
  phone: string;
  department: string;
  designation: string;
  employment_type: string;
  joining_date: string | null;
  work_location: string;
  employment_status: string;
  reporting_manager_name: string;
  reporting_manager_email: string;
  profile_completeness: number;
};

function renderValue(value: string | null | undefined) {
  return value && String(value).trim() ? String(value) : "—";
}

export default function HrmsMyProfilePage() {
  const { mutate: refresh } = useSWRConfig();
  const { data, error, mutate } = useSWR<{ profile: SelfProfile; payslipDetails?: MaskedPayslipDetails; pendingPayslipDetails?: MaskedPayslipDetails | null; canEditPayslipDetails?: boolean; canViewPay?: boolean }>("/api/hrms/profile/me", dashboardFetcher, {
    revalidateOnFocus: false,
  });
  const profile = data?.profile;

  return (
    <AccessGate permissionKey="employee_directory.view_self">
      <ModulePageFrame
        title="My Employee Profile"
        subtitle="View your employment record and update your payslip details."
        actions={data?.canViewPay ? <Link href="/salary" className={UI.secondaryButton}>My salary and payslips</Link> : null}
      >
        {error ? <p role="alert">Unable to load your profile. Please try again.</p> : !profile ? <p>Loading profile…</p> : <div className="grid gap-4 xl:grid-cols-3">
          <section className={UI.card + " p-4 xl:col-span-2"}>
            <div className="grid gap-3 md:grid-cols-2">
              <div className={UI.sectionCard + " p-3"}>
                <div className="text-xs text-[var(--ats-text-muted)]">Employee code</div>
                <div className="text-sm font-semibold text-[var(--ats-text)]">{renderValue(profile?.employee_code)}</div>
              </div>
              <div className={UI.sectionCard + " p-3"}>
                <div className="text-xs text-[var(--ats-text-muted)]">Full name</div>
                <div className="text-sm font-semibold text-[var(--ats-text)]">{renderValue(profile?.full_name)}</div>
              </div>
              <div className={UI.sectionCard + " p-3"}>
                <div className="text-xs text-[var(--ats-text-muted)]">Email</div>
                <div className="text-sm font-semibold text-[var(--ats-text)]">{renderValue(profile?.email)}</div>
              </div>
              <div className={UI.sectionCard + " p-3"}>
                <div className="text-xs text-[var(--ats-text-muted)]">Phone</div>
                <div className="text-sm font-semibold text-[var(--ats-text)]">{renderValue(profile?.phone)}</div>
              </div>
              <div className={UI.sectionCard + " p-3"}>
                <div className="text-xs text-[var(--ats-text-muted)]">Department</div>
                <div className="text-sm font-semibold text-[var(--ats-text)]">{renderValue(profile?.department)}</div>
              </div>
              <div className={UI.sectionCard + " p-3"}>
                <div className="text-xs text-[var(--ats-text-muted)]">Designation</div>
                <div className="text-sm font-semibold text-[var(--ats-text)]">{renderValue(profile?.designation)}</div>
              </div>
              <div className={UI.sectionCard + " p-3"}>
                <div className="text-xs text-[var(--ats-text-muted)]">Employment type</div>
                <div className="text-sm font-semibold text-[var(--ats-text)]">{renderValue(profile?.employment_type)}</div>
              </div>
              <div className={UI.sectionCard + " p-3"}>
                <div className="text-xs text-[var(--ats-text-muted)]">Joining date</div>
                <div className="text-sm font-semibold text-[var(--ats-text)]">{renderValue(profile?.joining_date)}</div>
              </div>
              <div className={UI.sectionCard + " p-3"}>
                <div className="text-xs text-[var(--ats-text-muted)]">Work location</div>
                <div className="text-sm font-semibold text-[var(--ats-text)]">{renderValue(profile?.work_location)}</div>
              </div>
              <div className={UI.sectionCard + " p-3"}>
                <div className="text-xs text-[var(--ats-text-muted)]">Employment status</div>
                <div className="text-sm font-semibold capitalize text-[var(--ats-text)]">{renderValue(profile?.employment_status)}</div>
              </div>
            </div>
          </section>

          <aside className={UI.card + " p-4"}>
            <div className="text-sm font-semibold text-[var(--ats-text)]">Reporting</div>
            <div className="mt-3 rounded-lg border border-[var(--ats-border)] p-3">
              <div className="text-xs text-[var(--ats-text-muted)]">Manager</div>
              <div className="text-sm font-semibold text-[var(--ats-text)]">{renderValue(profile?.reporting_manager_name)}</div>
              <div className="text-xs text-[var(--ats-text-muted)] mt-1">{renderValue(profile?.reporting_manager_email)}</div>
            </div>

            <div className="mt-4 rounded-lg border border-[var(--ats-border)] p-3">
              <div className="text-xs text-[var(--ats-text-muted)]">Profile completeness</div>
              <div className="text-lg font-semibold text-[var(--ats-text)]">{profile?.profile_completeness ?? 0}%</div>
              <div className="text-xs text-[var(--ats-text-muted)] mt-1">
                Ask HR to correct employment details.
              </div>
            </div>
          </aside>
        </div>}
        {profile && data?.canEditPayslipDetails && <EditOwnPayslipDetails phone={profile.phone || ""} saved={data.payslipDetails} pending={data.pendingPayslipDetails}
          onSaved={async () => {
            await Promise.all([mutate(), refresh(key => typeof key === "string" && key.startsWith(`/api/salary-structures/${profile.id}?`))]);
          }} />}
        <CorrectionRequests category="profile" />
      </ModulePageFrame>
    </AccessGate>
  );
}
