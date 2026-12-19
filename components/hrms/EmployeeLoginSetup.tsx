"use client";

import React from "react";
import useSWR, { useSWRConfig } from "swr";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { apiFetchJson } from "@/lib/apiClient";
import { UI } from "@/lib/ui";
import TemporaryPasswordCard, { type TemporaryCredential } from "@/components/auth/TemporaryPasswordCard";

export default function EmployeeLoginSetup({ employeeId, expanded = false }: { employeeId: number; expanded?: boolean }) {
  const { mutate: refresh } = useSWRConfig();
  const { data: me } = useSWR<{ user: { role: string }; permissions: Record<string, boolean> }>("/api/auth/me", dashboardFetcher);
  const allowed = me?.user.role !== "employee" && me?.permissions["employee_directory.manage"];
  const { data, error, mutate } = useSWR<{ email: string; loginReady: boolean; active: boolean; loginPath: string; expiresAt: string | null }>(allowed ? `/api/hrms/employees/${employeeId}/login` : null, dashboardFetcher);
  const [issued, setIssued] = React.useState<{ employeeId: number; credential: TemporaryCredential } | null>(null);
  const credential = issued?.employeeId === employeeId ? issued.credential : null;
  const [confirmReset, setConfirmReset] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState("");
  React.useEffect(() => { setMessage(""); setIssued(null); setConfirmReset(false); }, [employeeId]);
  if (!allowed) return null;
  async function issuePassword() {
    setBusy(true);
    setMessage("");
    try {
      const next = await apiFetchJson<TemporaryCredential>(`/api/hrms/employees/${employeeId}/login`, { method: "POST" });
      setIssued({ employeeId, credential: next });
      setConfirmReset(false);
      await Promise.allSettled([mutate(), refresh("/api/hrms/employees"), refresh(`/api/hrms/employees/${employeeId}/setup`)]);
    } catch (err) { setMessage(err instanceof Error ? err.message : "Could not generate a temporary password."); }
    finally { setBusy(false); }
  }
  return <details open={expanded} className={UI.card + " p-5 mb-5"}>
    <summary className="cursor-pointer font-semibold">Employee login</summary>
    {error ? <p className="mt-3 text-sm">{error.message || "Login setup is unavailable for this account."}</p> : !data ? <p className="mt-3">Loading login details…</p> : <div className="mt-4 space-y-3 text-sm">
      <p>Email: <strong>{data.email}</strong></p>
      <p>Status: {!data.active ? "Employee access inactive" : data.expiresAt ? Date.parse(data.expiresAt) <= Date.now() ? "Temporary password expired" : "Waiting for first sign-in" : data.loginReady ? "Ready to sign in" : "Password not set"}</p>
      <p>Sign-in page: <a href={data.loginPath} className="text-teal-700 underline">Employee HRMS sign in</a></p>
      <p className="text-[var(--ats-text-muted)]">This login opens the employee&apos;s own HRMS. Access is controlled through the employee role and individual permissions.</p>
      {credential ? <TemporaryPasswordCard credential={credential} onDismiss={() => setIssued(null)} /> : data.active && <div className="space-y-2">
        {confirmReset && <p>This replaces the previous password and signs the employee out.</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={UI.primaryButton} disabled={busy} onClick={() => {
            if (data.loginReady && !confirmReset) setConfirmReset(true);
            else void issuePassword();
          }}>{busy ? "Generating…" : data.loginReady && !confirmReset ? "Reset sign-in" : "Generate temporary password"}</button>
          {confirmReset && <button type="button" disabled={busy} className={UI.secondaryButton} onClick={() => setConfirmReset(false)}>Cancel</button>}
        </div>
      </div>}
    </div>}
    {message && <p className="mt-3 text-sm" role="alert">{message}</p>}
  </details>;
}
