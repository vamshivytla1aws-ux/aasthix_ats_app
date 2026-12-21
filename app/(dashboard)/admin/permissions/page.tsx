"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import AccessGate from "@/components/AccessGate";
import { Activity, KeyRound, Shield, ScrollText } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { UI } from "@/lib/ui";
import { INVITE_ROLES } from "@/lib/rbacConstants";
import { PERMISSION_CATALOG } from "@/lib/permissionCatalog";
import EmployeeFeatureControls from "@/components/hrms/EmployeeFeatureControls";
import { EMPLOYEE_FEATURES } from "@/lib/hrms/employeeFeatures";
import TemporaryPasswordCard, { type TemporaryCredential } from "@/components/auth/TemporaryPasswordCard";

type UserRow = {
  id: number;
  full_name: string;
  email: string;
  role: string;
  permissions: Record<string, boolean>;
  access_scope: "own" | "team" | "all";
  is_active: boolean;
  temporary_password_expires_at: string | null;
  permission_sources?: Record<string, "owner" | "override" | "role_template">;
};
type EmailHealth = { configuration: { provider_order: string[]; resend_configured: boolean; smtp_configured: boolean; sender: string | null; sender_domain_valid: boolean }; recent_events: Array<{ provider: string; status: string; error_category?: string; error_detail?: string; created_at: string }> };
type HrmsSchemaDiagnostics = {
  status: "healthy" | "warning";
  missing_tables: string[];
  missing_columns: string[];
  checked_at: string;
  recommended_migrations: string[];
};

export default function AdminPermissionsPage() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [keys, setKeys] = useState<string[]>([]);
  const [roles, setRoles] = useState<string[]>(["admin", "user"]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<number | null>(null);
  const [hrmsDiagnostics, setHrmsDiagnostics] = useState<HrmsSchemaDiagnostics | null>(null);

  const [userName, setUserName] = useState("");
  const [workEmail, setWorkEmail] = useState("");
  const [userRole, setUserRole] = useState("");
  const [userSearch, setUserSearch] = useState("");
  const [advancedUserId, setAdvancedUserId] = useState<number | null>(null);
  const [addBusy, setAddBusy] = useState(false);
  const [accountError, setAccountError] = useState("");
  const [credential, setCredential] = useState<TemporaryCredential | null>(null);
  const [emailTestMessage, setEmailTestMessage] = useState<string | null>(null);
  const [emailHealth, setEmailHealth] = useState<EmailHealth | null>(null);
  const [emailTestBusy, setEmailTestBusy] = useState(false);

  const [pwUser, setPwUser] = useState<UserRow | null>(null);
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMessage, setPwMessage] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetchJson<{ users: UserRow[]; permission_keys: string[]; roles?: string[] }>(
        "/api/admin/users-permissions"
      );
      try {
        const diagnostics = await apiFetchJson<{ diagnostics: HrmsSchemaDiagnostics }>("/api/hrms/diagnostics/schema");
        setHrmsDiagnostics(diagnostics.diagnostics || null);
      } catch {
        setHrmsDiagnostics(null);
      }
      setUsers(data.users || []);
      setKeys(data.permission_keys || []);
      if (Array.isArray(data.roles) && data.roles.length) setRoles(data.roles);
      const health = await apiFetchJson<EmailHealth>("/api/admin/email-health").catch(() => null);
      setEmailHealth(health);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to load permissions";
      setError(msg);
    } finally {
      setLoading(false);
    }
  }

  async function sendEmailTest() {
    setEmailTestBusy(true);
    setEmailTestMessage(null);
    try {
      const data = await apiFetchJson<{ result: { sent: boolean; provider?: string; detail?: string } }>("/api/admin/email-health", { method: "POST" });
      setEmailTestMessage(data.result.sent ? `Test email sent via ${data.result.provider}.` : data.result.detail || "Test email failed.");
    } catch (err) {
      setEmailTestMessage(err instanceof Error ? err.message : "Test email failed.");
    } finally {
      setEmailHealth(await apiFetchJson<EmailHealth>("/api/admin/email-health").catch(() => null));
      setEmailTestBusy(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function saveUser(id: number, patch: { role?: string; permissions?: Record<string, boolean>; access_scope?: "own" | "team" | "all"; is_active?: boolean; revoke_sessions?: boolean }): Promise<boolean> {
    setSaving(id);
    setError(null);
    try {
      await apiFetchJson("/api/admin/users-permissions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: id, ...patch }),
      });
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to save permission";
      setError(msg);
      return false;
    } finally {
      setSaving(null);
    }
  }

  async function submitPasswordReset(e: React.FormEvent) {
    e.preventDefault();
    if (!pwUser) return;
    setPwMessage(null);
    setPwBusy(true);
    try {
      const result = await apiFetchJson<TemporaryCredential>("/api/admin/users/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: pwUser.id }),
      });
      setCredential(result);
      setPwUser(null);
      setUsers(current => current.map(user => user.id === pwUser.id ? { ...user, temporary_password_expires_at: result.expiresAt } : user));
    } catch (err: unknown) {
      setPwMessage(err instanceof Error ? err.message : "Could not generate a temporary password.");
    } finally {
      setPwBusy(false);
    }
  }

  async function addUser(e: React.FormEvent) {
    e.preventDefault();
    setAddBusy(true);
    setAccountError("");
    try {
      const result = await apiFetchJson<TemporaryCredential>("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: userName, email: workEmail, role: userRole }),
      });
      setCredential(result);
      setUserName("");
      setWorkEmail("");
      setUserRole("");
      await load();
    } catch (err: unknown) {
      setAccountError(err instanceof Error ? err.message : "Could not add the user.");
    } finally {
      setAddBusy(false);
    }
  }

  return (
    <AccessGate permissionKey="access_control.manage">
    <div className={["space-y-4", UI.pageShell].join(" ")}>
      <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
        <h1 className="inline-flex items-center gap-2 text-2xl font-semibold text-slate-900">
          <Shield className="h-5 w-5 text-blue-600" />
          Access Control
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Add workspace users and manage what each role can access.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link href="/admin/disposition-reasons" className={UI.secondaryButton + " py-1.5 text-xs"}>
            Disposition reasons →
          </Link>
          <Link
            href="/admin/audit"
            className={UI.secondaryButton + " inline-flex items-center gap-1 py-1.5 text-xs"}
          >
            <ScrollText className="h-3.5 w-3.5" />
            Audit log →
          </Link>
          <Link href="/admin/call-health" className={UI.secondaryButton + " inline-flex items-center gap-1 py-1.5 text-xs"}><Activity className="h-3.5 w-3.5" />Call health</Link>
        </div>
      </div>

      {hrmsDiagnostics?.status === "warning" ? (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 shadow-sm">
          <div className="font-semibold">HRMS schema warning</div>
          <div className="mt-1 text-xs">
            Missing columns: {hrmsDiagnostics.missing_columns.join(", ") || "None"}
          </div>
          <div className="mt-1 text-xs">
            Missing tables: {hrmsDiagnostics.missing_tables.join(", ") || "None"}
          </div>
          {hrmsDiagnostics.recommended_migrations.length ? (
            <div className="mt-2 text-xs font-medium">
              Suggested migration: {hrmsDiagnostics.recommended_migrations.join(" | ")}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
        <h2 className="inline-flex items-center gap-2 text-lg font-semibold text-slate-900">
          Add user
        </h2>
        <p className="mt-1 text-sm text-slate-600">Create an account and get a temporary password to share privately. It expires in 24 hours.</p>
        <form onSubmit={addUser} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label className={UI.label} htmlFor="add-user-name">Full name</label>
            <input id="add-user-name" className={UI.input} required maxLength={160} value={userName} onChange={event => setUserName(event.target.value)} />
          </div>
          <div className="flex-1">
            <label className={UI.label} htmlFor="add-user-email">Work email</label>
            <input id="add-user-email" type="email" className={UI.input} required maxLength={254} value={workEmail} onChange={event => setWorkEmail(event.target.value)} />
          </div>
          <div className="sm:w-48">
            <label className={UI.label} htmlFor="add-user-role">Role</label>
            <select id="add-user-role" className={UI.select} required value={userRole} onChange={event => setUserRole(event.target.value)}>
              <option value="" disabled>Select a role</option>
              {INVITE_ROLES.map(role => <option key={role} value={role}>{role.replace(/_/g, " ").replace(/^./, char => char.toUpperCase())}</option>)}
            </select>
          </div>
          <button type="submit" disabled={addBusy || pwBusy || Boolean(credential)} className={UI.primaryButton}>{addBusy ? "Adding…" : "Add user"}</button>
        </form>
        {accountError && <p role="alert" className="mt-3 text-sm text-red-700">{accountError}</p>}
      </div>

      {credential && <TemporaryPasswordCard credential={credential} onDismiss={() => setCredential(null)} />}

      <section className={UI.card}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h2 className="text-lg font-semibold text-[var(--ats-text)]">Email health</h2><p className="text-sm text-[var(--ats-text-muted)]">Check delivery for workspace emails.</p></div>
          <button type="button" className={UI.secondaryButton} disabled={emailTestBusy} onClick={sendEmailTest}>{emailTestBusy ? "Sending test..." : "Send test to owner"}</button>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-[var(--ats-border)] p-3 text-sm"><span className="block text-xs text-[var(--ats-text-muted)]">Provider order</span>{emailHealth?.configuration.provider_order.join(" -> ") || "Not available"}</div>
          <div className="rounded-xl border border-[var(--ats-border)] p-3 text-sm"><span className="block text-xs text-[var(--ats-text-muted)]">Resend sender</span>{emailHealth?.configuration.sender || "Not configured"}</div>
          <div className="rounded-xl border border-[var(--ats-border)] p-3 text-sm"><span className="block text-xs text-[var(--ats-text-muted)]">Last delivery</span>{emailHealth?.recent_events[0] ? `${emailHealth.recent_events[0].status} via ${emailHealth.recent_events[0].provider}` : "No delivery history"}</div>
        </div>
        {emailHealth?.configuration.sender_domain_valid === false && <p className="mt-2 text-sm text-rose-700">The Resend sender uses a different domain from the configured verified domain.</p>}
        {emailHealth?.recent_events.find(event => event.status === "failed" && event.error_detail)?.error_detail &&
          <p className="mt-2 text-sm">Latest failure · {emailHealth.recent_events.find(event => event.status === "failed" && event.error_detail)?.error_detail}</p>}
        {emailTestMessage && <p role="status" className="mt-2 text-sm">{emailTestMessage}</p>}
      </section>

      {pwUser && !credential && (
        <section className={UI.card}>
          <h2 className="inline-flex items-center gap-2 text-lg font-semibold"><KeyRound className="h-4 w-4" />Generate temporary password</h2>
          <p className="mt-2 text-sm">Generate a new password for <strong>{pwUser.email}</strong>. This replaces the previous password and signs the user out.</p>
          <form onSubmit={submitPasswordReset} className="mt-3 flex flex-wrap gap-2">
            <button type="submit" disabled={pwBusy || addBusy} className={UI.primaryButton}>{pwBusy ? "Generating…" : "Generate temporary password"}</button>
            <button type="button" disabled={pwBusy} className={UI.secondaryButton} onClick={() => setPwUser(null)}>Cancel</button>
          </form>
          {pwMessage && <p role="alert" className="mt-2 text-sm text-red-700">{pwMessage}</p>}
        </section>
      )}

      {error ? <div className="text-sm text-red-600">{error}</div> : null}

      <section className={UI.card}>
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-semibold text-[var(--ats-text)]">Workspace users</h2><p className="text-sm text-[var(--ats-text-muted)]">Assign a role template and data scope. Use advanced access only for exceptions.</p></div><input className={`${UI.input} max-w-sm`} type="search" value={userSearch} onChange={(event) => setUserSearch(event.target.value)} placeholder="Search name or email" /></div>
        {loading ? <div className="py-10 text-center text-sm text-[var(--ats-text-muted)]">Loading users...</div> : <div className="mt-4 space-y-3">{users.filter((user) => `${user.full_name} ${user.email}`.toLowerCase().includes(userSearch.toLowerCase())).map((u) => (
          <article key={u.id} className="rounded-[var(--ats-radius-lg)] border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-4">
            <div className="grid gap-3 lg:grid-cols-[minmax(220px,1fr)_180px_180px_auto] lg:items-center"><div><div className="flex items-center gap-2"><span className="font-semibold text-[var(--ats-text)]">{u.full_name}</span><span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${u.is_active ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}>{u.is_active ? "Active" : "Deactivated"}</span></div><div className="text-xs text-[var(--ats-text-muted)]">{u.email}</div>{u.temporary_password_expires_at && <p className="text-xs text-[var(--ats-text-muted)]">{Date.parse(u.temporary_password_expires_at) <= Date.now() ? "Temporary password expired" : "Waiting for first sign-in"}</p>}</div>
              <div><label className={UI.label}>Role template</label><select className={UI.select} value={u.role} disabled={saving === u.id || u.role === "workspace_owner"} onChange={async (event) => { const prevRole = u.role; const role = event.target.value; setUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, role } : item))); const ok = await saveUser(u.id, { role }); if (ok) { await load(); } else { setUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, role: prevRole } : item))); } }}>{roles.filter((role) => role !== "workspace_owner" || u.role === "workspace_owner").map((role) => <option key={role} value={role}>{role.replace(/_/g, " ")}</option>)}</select></div>
              <div><label className={UI.label}>Data scope</label><select className={UI.select} value={u.access_scope || "own"} disabled={saving === u.id || u.role === "workspace_owner"} onChange={async (event) => { const prevScope = u.access_scope || "own"; const access_scope = event.target.value as "own" | "team" | "all"; setUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, access_scope } : item))); const ok = await saveUser(u.id, { access_scope }); if (!ok) { setUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, access_scope: prevScope } : item))); } }}><option value="own">Own records</option><option value="team">Assigned / team</option><option value="all">All records</option></select></div>
              <div className="flex flex-wrap gap-2"><button type="button" className={UI.secondaryButton} onClick={() => setAdvancedUserId(advancedUserId === u.id ? null : u.id)}>Advanced access</button><button type="button" className={UI.secondaryButton} disabled={!u.is_active || u.role === "workspace_owner" || pwBusy || addBusy || Boolean(credential)} onClick={() => { setPwUser(u); setPwMessage(null); }}>Reset sign-in</button><button type="button" className={UI.secondaryButton} disabled={saving === u.id || u.role === "workspace_owner"} onClick={async () => { const nextActive = !u.is_active; if (!nextActive && !window.confirm(`Deactivate ${u.email}? They will be signed out immediately.`)) return; const ok = await saveUser(u.id, { is_active: nextActive }); if (ok) { setUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, is_active: nextActive } : item))); } }}>{u.is_active ? "Deactivate" : "Reactivate"}</button></div>
            </div>
            <div className="mt-3 rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-3 py-2 text-xs text-[var(--ats-text-muted)]"><strong className="text-[var(--ats-text)]">Effective access:</strong> {Object.values(u.permissions || {}).filter(Boolean).length} capabilities · {u.access_scope || "own"} data scope</div>
            {u.role === "employee" && <EmployeeFeatureControls employeeId={u.id} features={EMPLOYEE_FEATURES.map(feature => ({ id: feature.id, label: feature.label, enabled: u.permissions[feature.view] === true }))} canManage onUpdated={load} />}
            {advancedUserId === u.id ? <div className="mt-3 border-t border-[var(--ats-border)] pt-3"><div className="mb-3 flex items-center justify-between"><div><span className="text-sm font-semibold">Module and action access</span><p className="text-xs text-[var(--ats-text-muted)]">Each item shows its effective source: role template, explicit override, or owner.</p></div><button type="button" disabled={saving === u.id || u.role === "workspace_owner"} className={UI.secondaryButton} onClick={async () => { if (!window.confirm(`Revoke all active sessions for ${u.email}?`)) return; await saveUser(u.id, { revoke_sessions: true }); }}>Revoke active sessions</button></div><div className="grid gap-3 lg:grid-cols-2">{PERMISSION_CATALOG.map((module) => <section key={module.id} className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-3"><div className="mb-2"><div className="text-sm font-semibold text-[var(--ats-text)]">{module.label}</div><div className="text-xs text-[var(--ats-text-muted)]">{module.description}</div></div><div className="space-y-1.5">{[...module.view, ...module.manage, ...(module.advanced || [])].map((key) => <label key={key} className="flex items-center justify-between gap-2 rounded-lg bg-[var(--ats-bg-panel)] px-2.5 py-2 text-xs"><span className="flex items-center gap-2"><input type="checkbox" checked={Boolean(u.permissions?.[key])} disabled={saving === u.id || u.role === "workspace_owner"} onChange={async (event) => { const allowed = event.target.checked; const prevAllowed = Boolean(u.permissions?.[key]); const prevSources = u.permission_sources; setUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, permissions: { ...item.permissions, [key]: allowed }, permission_sources: { ...item.permission_sources, [key]: "override" } } : item))); const ok = await saveUser(u.id, { permissions: { [key]: allowed } }); if (!ok) { setUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, permissions: { ...item.permissions, [key]: prevAllowed }, permission_sources: prevSources } : item))); } }} /><span>{key.split(".").slice(1).join(" ").replace(/_/g, " ")}</span></span><span className="rounded-full border border-[var(--ats-border)] px-2 py-0.5 text-[10px] text-[var(--ats-text-muted)]">{u.permission_sources?.[key]?.replace("_", " ") || "role template"}</span></label>)}</div></section>)}</div></div> : null}
          </article>
        ))}</div>}
      </section>
    </div>
    </AccessGate>
  );
}
