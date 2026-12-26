"use client";

import React, { useCallback, useEffect, useState } from "react";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import Link from "next/link";
import AccessGate from "@/components/AccessGate";
import { Activity, KeyRound, Shield, ScrollText, Users, Building2, ShieldCheck, Mail } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { UI } from "@/lib/ui";
import { INVITE_ROLES } from "@/lib/rbacConstants";
import { PERMISSION_CATALOG } from "@/lib/permissionCatalog";
import EmployeeFeatureControls from "@/components/hrms/EmployeeFeatureControls";
import { EMPLOYEE_FEATURES } from "@/lib/hrms/employeeFeatures";
import TemporaryPasswordCard, { type TemporaryCredential } from "@/components/auth/TemporaryPasswordCard";
import EnterpriseOrgGroupsTab from "@/components/admin/EnterpriseOrgGroupsTab";
import EnterpriseRolesTab from "@/components/admin/EnterpriseRolesTab";
import EnterpriseInvitesTab from "@/components/admin/EnterpriseInvitesTab";

type UserRow = {
  id: number;
  full_name: string;
  email: string;
  role: string;
  permissions: Record<string, boolean>;
  access_scope: "own" | "team" | "all";
  is_active: boolean;
  department_id?: number | null;
  department_name?: string | null;
  location_id?: number | null;
  location_name?: string | null;
  groups?: Array<{ id: number; name: string; slug: string }>;
  temporary_password_expires_at: string | null;
  permission_sources?: Record<string, "owner" | "override" | "group" | "role_template">;
};

type MigrationSummary = {
  total_users: number;
  active_users: number;
  with_department: number;
  with_location: number;
  with_groups: number;
};

type OrgOption = { id: number; name: string };
type GroupOption = { id: number; name: string };
type EmailHealth = {
  configuration: { provider_order: string[]; resend_configured: boolean; smtp_configured: boolean; sender: string | null; sender_domain_valid: boolean };
  recent_events: Array<{ provider: string; status: string; error_category?: string; error_detail?: string; created_at: string }>;
};
type HrmsSchemaDiagnostics = {
  status: "healthy" | "warning";
  missing_tables: string[];
  missing_columns: string[];
  checked_at: string;
  recommended_migrations: string[];
};

export default function AdminPermissionsPage() {
  const [activeTab, setActiveTab] = useState<"users" | "org" | "roles" | "invites">("users");
  const [users, setUsers] = useState<UserRow[]>([]);
  const [totalUsers, setTotalUsers] = useState(0);
  const [page, setPage] = useState(0);
  const pageSize = 25;
  const [hasOrgSchema, setHasOrgSchema] = useState(true);
  const [migrationSummary, setMigrationSummary] = useState<MigrationSummary | null>(null);
  const [departments, setDepartments] = useState<OrgOption[]>([]);
  const [locations, setLocations] = useState<OrgOption[]>([]);
  const [groups, setGroups] = useState<GroupOption[]>([]);

  const [roles, setRoles] = useState<string[]>(["admin", "user"]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState<number | null>(null);
  const [hrmsDiagnostics, setHrmsDiagnostics] = useState<HrmsSchemaDiagnostics | null>(null);

  const [userName, setUserName] = useState("");
  const [workEmail, setWorkEmail] = useState("");
  const [userRole, setUserRole] = useState("");
  const [userSearch, setUserSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [deptFilter, setDeptFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkAction, setBulkAction] = useState<string>("set_role");
  const [bulkValue, setBulkValue] = useState<string>("interviewer");
  const [bulkBusy, setBulkBusy] = useState(false);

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

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ limit: String(pageSize), offset: String(page * pageSize) });
      if (userSearch.trim()) qs.set("q", userSearch.trim());
      if (roleFilter) qs.set("role", roleFilter);
      if (deptFilter) qs.set("department_id", deptFilter);
      if (statusFilter) qs.set("status", statusFilter);

      const data = await apiFetchJson<{
        users: UserRow[];
        total?: number;
        has_org_schema?: boolean;
        migration_summary?: MigrationSummary | null;
        roles?: string[];
      }>(`/api/admin/users-permissions?${qs.toString()}`);

      setUsers(data.users || []);
      setTotalUsers(data.total ?? (data.users?.length || 0));
      setHasOrgSchema(data.has_org_schema !== false);
      setMigrationSummary(data.migration_summary ?? null);
      if (Array.isArray(data.roles) && data.roles.length) setRoles(data.roles);

      const [orgRes, grpRes, health, diagnostics] = await Promise.all([
        apiFetchJson<{ departments: OrgOption[]; locations: OrgOption[] }>("/api/admin/org").catch(() => null),
        apiFetchJson<{ groups: GroupOption[] }>("/api/admin/groups").catch(() => null),
        apiFetchJson<EmailHealth>("/api/admin/email-health").catch(() => null),
        apiFetchJson<{ diagnostics: HrmsSchemaDiagnostics }>("/api/hrms/diagnostics/schema").catch(() => null),
      ]);
      if (orgRes) {
        setDepartments(orgRes.departments || []);
        setLocations(orgRes.locations || []);
      }
      if (grpRes) setGroups(grpRes.groups || []);
      setEmailHealth(health);
      setHrmsDiagnostics(diagnostics?.diagnostics || null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load permissions");
    } finally {
      setLoading(false);
    }
  }, [page, userSearch, roleFilter, deptFilter, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveUser(
    id: number,
    patch: {
      role?: string;
      permissions?: Record<string, boolean>;
      access_scope?: "own" | "team" | "all";
      department_id?: number | null;
      location_id?: number | null;
      is_active?: boolean;
      revoke_sessions?: boolean;
    },
  ): Promise<boolean> {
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
      setError(err instanceof Error ? err.message : "Failed to save permission");
      return false;
    } finally {
      setSaving(null);
    }
  }

  async function runBulkAction() {
    if (selectedIds.size === 0) return;
    setBulkBusy(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        user_ids: [...selectedIds],
        action: bulkAction,
        value: ["deactivate", "reactivate"].includes(bulkAction) ? null : bulkValue,
      };
      const res = await apiFetchJson<{ updated_count: number; skipped: Array<{ id: number; reason: string }> }>(
        "/api/admin/users-permissions/bulk",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      setNotice(`Bulk update complete: ${res.updated_count} updated, ${res.skipped.length} skipped.`);
      setSelectedIds(new Set());
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bulk update failed.");
    } finally {
      setBulkBusy(false);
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
      setUsers((current) => current.map((user) => (user.id === pwUser.id ? { ...user, temporary_password_expires_at: result.expiresAt } : user)));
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

  const totalPages = Math.max(1, Math.ceil(totalUsers / pageSize));
  const toggleSelect = (id: number) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <AccessGate permissionKey="access_control.manage">
      <div className={["space-y-4", UI.pageShell].join(" ")}>
        <div className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="inline-flex items-center gap-2 text-2xl font-semibold text-[var(--ats-text)]">
                <Shield className="h-5 w-5 text-blue-600" />
                Enterprise Access Control
              </h1>
              <p className="mt-1 text-sm text-[var(--ats-text-muted)]">
                4 canonical groups — <strong>Employees</strong> (self-service HRMS), <strong>Recruiters</strong> (core recruiting + self-service HRMS; no Clients/Finance/More), <strong>Admins</strong> (full board except workspace deletion & owner controls), and <strong>Workspace Owners</strong> (unrestricted).
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/admin/disposition-reasons" className={UI.secondaryButton + " py-1.5 text-xs"}>Disposition reasons →</Link>
              <Link href="/admin/audit" className={UI.secondaryButton + " inline-flex items-center gap-1 py-1.5 text-xs"}><ScrollText className="h-3.5 w-3.5" />Audit log →</Link>
              <Link href="/admin/call-health" className={UI.secondaryButton + " inline-flex items-center gap-1 py-1.5 text-xs"}><Activity className="h-3.5 w-3.5" />Call health</Link>
            </div>
          </div>

          {/* Enterprise Navigation Tabs */}
          <div className="mt-4 flex flex-wrap gap-1 border-t border-[var(--ats-border)] pt-3">
            {[
              { id: "users" as const, label: `Users (${totalUsers})`, icon: <Users className="h-3.5 w-3.5" /> },
              { id: "org" as const, label: "Org & Groups", icon: <Building2 className="h-3.5 w-3.5" /> },
              { id: "roles" as const, label: "Roles & Templates", icon: <ShieldCheck className="h-3.5 w-3.5" /> },
              { id: "invites" as const, label: "Bulk Invites", icon: <Mail className="h-3.5 w-3.5" /> },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={[
                  "inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition",
                  activeTab === t.id
                    ? "bg-indigo-600 text-white shadow-sm"
                    : "text-[var(--ats-text-muted)] hover:bg-[var(--ats-bg-elevated)] hover:text-[var(--ats-text)]",
                ].join(" ")}
              >
                {t.icon}
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {!hasOrgSchema ? (
          <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
            <strong>Migration pending:</strong> Run <code>node scripts/migrateEnterpriseAccess.mjs --dry-run</code> and then <code>--apply</code> to migrate existing users into Departments, Locations, and Groups.
          </div>
        ) : migrationSummary ? (
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3 text-xs"><span className="text-[var(--ats-text-muted)]">Active / Total</span><div className="mt-0.5 text-lg font-bold text-[var(--ats-text)]">{migrationSummary.active_users} / {migrationSummary.total_users}</div></div>
            <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3 text-xs"><span className="text-[var(--ats-text-muted)]">With Department</span><div className="mt-0.5 text-lg font-bold text-[var(--ats-text)]">{migrationSummary.with_department}</div></div>
            <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3 text-xs"><span className="text-[var(--ats-text-muted)]">With Location</span><div className="mt-0.5 text-lg font-bold text-[var(--ats-text)]">{migrationSummary.with_location}</div></div>
            <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3 text-xs"><span className="text-[var(--ats-text-muted)]">In User Groups</span><div className="mt-0.5 text-lg font-bold text-[var(--ats-text)]">{migrationSummary.with_groups}</div></div>
          </div>
        ) : null}

        {hrmsDiagnostics?.status === "warning" ? (
          <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 shadow-sm">
            <div className="font-semibold">HRMS schema warning</div>
            <div className="mt-1 text-xs">Missing columns: {hrmsDiagnostics.missing_columns.join(", ") || "None"}</div>
            <div className="mt-1 text-xs">Missing tables: {hrmsDiagnostics.missing_tables.join(", ") || "None"}</div>
          </div>
        ) : null}

        {activeTab === "org" ? <EnterpriseOrgGroupsTab onChanged={() => void load()} /> : null}
        {activeTab === "roles" ? <EnterpriseRolesTab /> : null}
        {activeTab === "invites" ? <EnterpriseInvitesTab /> : null}

        {activeTab === "users" ? (
          <>
            <div className={UI.card}>
              <h2 className="text-lg font-semibold text-[var(--ats-text)]">Add user</h2>
              <p className="mt-1 text-xs text-[var(--ats-text-muted)]">Create a single account with a 24-hour temporary password (or use the Bulk Invites tab for cohorts).</p>
              <form onSubmit={addUser} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1"><label className={UI.label} htmlFor="add-user-name">Full name</label><input id="add-user-name" className={UI.input} required maxLength={160} value={userName} onChange={(e) => setUserName(e.target.value)} /></div>
                <div className="flex-1"><label className={UI.label} htmlFor="add-user-email">Work email</label><input id="add-user-email" type="email" className={UI.input} required maxLength={254} value={workEmail} onChange={(e) => setWorkEmail(e.target.value)} /></div>
                <div className="sm:w-48">
                  <label className={UI.label} htmlFor="add-user-role">Role</label>
                  <select id="add-user-role" className={UI.select} required value={userRole} onChange={(e) => setUserRole(e.target.value)}>
                    <option value="" disabled>Select a role</option>
                    {INVITE_ROLES.map((role) => <option key={role} value={role}>{role.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())}</option>)}
                  </select>
                </div>
                <button type="submit" disabled={addBusy || pwBusy || Boolean(credential)} className={UI.primaryButton}>{addBusy ? "Adding…" : "Add user"}</button>
              </form>
              {accountError && <p role="alert" className="mt-3 text-sm text-red-700">{accountError}</p>}
            </div>

            {credential && <TemporaryPasswordCard credential={credential} onDismiss={() => setCredential(null)} />}

            <section className={UI.card}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><h2 className="text-lg font-semibold text-[var(--ats-text)]">Email health</h2><p className="text-xs text-[var(--ats-text-muted)]">Check delivery for workspace emails.</p></div>
                <button type="button" className={UI.secondaryButton} disabled={emailTestBusy} onClick={sendEmailTest}>{emailTestBusy ? "Sending test..." : "Send test to owner"}</button>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-[var(--ats-border)] p-3 text-xs"><span className="block text-[var(--ats-text-muted)]">Provider order</span>{emailHealth?.configuration.provider_order.join(" -> ") || "Not available"}</div>
                <div className="rounded-xl border border-[var(--ats-border)] p-3 text-xs"><span className="block text-[var(--ats-text-muted)]">Resend sender</span>{emailHealth?.configuration.sender || "Not configured"}</div>
                <div className="rounded-xl border border-[var(--ats-border)] p-3 text-xs"><span className="block text-[var(--ats-text-muted)]">Last delivery</span>{emailHealth?.recent_events[0] ? `${emailHealth.recent_events[0].status} via ${emailHealth.recent_events[0].provider}` : "No delivery history"}</div>
              </div>
              {emailTestMessage && <p role="status" className="mt-2 text-xs">{emailTestMessage}</p>}
            </section>

            {pwUser && !credential && (
              <section className={UI.card}>
                <h2 className="inline-flex items-center gap-2 text-lg font-semibold"><KeyRound className="h-4 w-4" />Generate temporary password</h2>
                <p className="mt-2 text-sm">Generate a new password for <strong>{pwUser.email}</strong>. This signs the user out immediately.</p>
                <form onSubmit={submitPasswordReset} className="mt-3 flex flex-wrap gap-2">
                  <button type="submit" disabled={pwBusy || addBusy} className={UI.primaryButton}>{pwBusy ? "Generating…" : "Generate temporary password"}</button>
                  <button type="button" disabled={pwBusy} className={UI.secondaryButton} onClick={() => setPwUser(null)}>Cancel</button>
                </form>
                {pwMessage && <p role="alert" className="mt-2 text-sm text-red-700">{pwMessage}</p>}
              </section>
            )}

            {error ? <div className="text-sm text-rose-600">{error}</div> : null}
            {notice ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200">{notice}</div> : null}

            <section className={UI.card}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div><h2 className="text-lg font-semibold text-[var(--ats-text)]">Workspace users ({totalUsers})</h2><p className="text-xs text-[var(--ats-text-muted)]">Server-paginated directory with bulk role, scope, org, and group controls.</p></div>
                <div className="flex flex-wrap gap-2">
                  <input className={`${UI.input} w-52`} type="search" value={userSearch} onChange={(e) => { setUserSearch(e.target.value); setPage(0); }} placeholder="Search name or email" />
                  <select className={`${UI.select} w-36`} value={roleFilter} onChange={(e) => { setRoleFilter(e.target.value); setPage(0); }}>
                    <option value="">All roles</option>
                    {roles.map((r) => <option key={r} value={r}>{r.replace(/_/g, " ")}</option>)}
                  </select>
                  {departments.length > 0 ? (
                    <select className={`${UI.select} w-40`} value={deptFilter} onChange={(e) => { setDeptFilter(e.target.value); setPage(0); }}>
                      <option value="">All depts</option>
                      {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                  ) : null}
                  <select className={`${UI.select} w-32`} value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(0); }}>
                    <option value="">All status</option>
                    <option value="active">Active</option>
                    <option value="inactive">Deactivated</option>
                  </select>
                </div>
              </div>

              {selectedIds.size > 0 ? (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-indigo-300 bg-indigo-50 px-3.5 py-2.5 text-xs dark:border-indigo-700 dark:bg-indigo-950/40">
                  <span className="font-semibold text-indigo-800 dark:text-indigo-200">{selectedIds.size} selected</span>
                  <select value={bulkAction} onChange={(e) => { setBulkAction(e.target.value); setBulkValue(""); }} className={`${UI.select} w-40`}>
                    <option value="set_role">Set role</option>
                    <option value="set_scope">Set data scope</option>
                    <option value="set_department">Assign department</option>
                    <option value="set_location">Assign location</option>
                    <option value="add_to_group">Add to group</option>
                    <option value="deactivate">Deactivate</option>
                    <option value="reactivate">Reactivate</option>
                  </select>
                  {bulkAction === "set_role" ? (
                    <select value={bulkValue} onChange={(e) => setBulkValue(e.target.value)} className={`${UI.select} w-40`}>
                      <option value="">Select role...</option>
                      {INVITE_ROLES.map((r) => <option key={r} value={r}>{r.replace(/_/g, " ")}</option>)}
                    </select>
                  ) : bulkAction === "set_scope" ? (
                    <select value={bulkValue} onChange={(e) => setBulkValue(e.target.value)} className={`${UI.select} w-36`}>
                      <option value="">Select scope...</option>
                      <option value="own">Own</option>
                      <option value="team">Team</option>
                      <option value="all">All</option>
                    </select>
                  ) : bulkAction === "set_department" ? (
                    <select value={bulkValue} onChange={(e) => setBulkValue(e.target.value)} className={`${UI.select} w-40`}>
                      <option value="">Select dept...</option>
                      {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                  ) : bulkAction === "set_location" ? (
                    <select value={bulkValue} onChange={(e) => setBulkValue(e.target.value)} className={`${UI.select} w-40`}>
                      <option value="">Select location...</option>
                      {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </select>
                  ) : bulkAction === "add_to_group" ? (
                    <select value={bulkValue} onChange={(e) => setBulkValue(e.target.value)} className={`${UI.select} w-40`}>
                      <option value="">Select group...</option>
                      {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                    </select>
                  ) : null}
                  <button type="button" disabled={bulkBusy} onClick={() => void runBulkAction()} className={UI.primaryButton}>{bulkBusy ? "Applying..." : "Apply bulk action"}</button>
                  <button type="button" onClick={() => setSelectedIds(new Set())} className={UI.secondaryButton}>Clear</button>
                </div>
              ) : null}

              {loading ? <div className="py-10 text-center text-sm text-[var(--ats-text-muted)]">Loading users...</div> : (
                <div className="mt-4 space-y-3">
                  {users.map((u) => (
                    <article key={u.id} className="rounded-[var(--ats-radius-lg)] border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-4">
                      <div className="grid gap-3 lg:grid-cols-[auto_minmax(210px,1fr)_165px_165px_auto] lg:items-center">
                        <input
                          type="checkbox"
                          aria-label={`Select ${u.email}`}
                          checked={selectedIds.has(u.id)}
                          disabled={u.role === "workspace_owner"}
                          onChange={() => toggleSelect(u.id)}
                        />
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-[var(--ats-text)]">{u.full_name}</span>
                            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${u.is_active ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}>{u.is_active ? "Active" : "Deactivated"}</span>
                          </div>
                          <div className="text-xs text-[var(--ats-text-muted)]">{u.email}</div>
                          <div className="mt-1 flex flex-wrap gap-1.5 text-[10px] text-[var(--ats-text-muted)]">
                            {u.department_name ? <span className="rounded border border-[var(--ats-border)] px-1.5 py-0.5">{u.department_name}</span> : null}
                            {u.location_name ? <span className="rounded border border-[var(--ats-border)] px-1.5 py-0.5">{u.location_name}</span> : null}
                            {u.groups?.map((g) => <span key={g.id} className="rounded bg-indigo-50 px-1.5 py-0.5 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300">{g.name}</span>)}
                          </div>
                        </div>
                        <div>
                          <label className={UI.label}>Role template</label>
                          <select className={UI.select} value={u.role} disabled={saving === u.id || u.role === "workspace_owner"} onChange={async (e) => {
                            const prev = u.role;
                            const role = e.target.value;
                            setUsers((curr) => curr.map((item) => (item.id === u.id ? { ...item, role } : item)));
                            const ok = await saveUser(u.id, { role });
                            if (ok) await load();
                            else setUsers((curr) => curr.map((item) => (item.id === u.id ? { ...item, role: prev } : item)));
                          }}>
                            {roles.filter((r) => r !== "workspace_owner" || u.role === "workspace_owner").map((r) => <option key={r} value={r}>{r.replace(/_/g, " ")}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className={UI.label}>Data scope</label>
                          <select className={UI.select} value={u.access_scope || "own"} disabled={saving === u.id || u.role === "workspace_owner"} onChange={async (e) => {
                            const prev = u.access_scope || "own";
                            const access_scope = e.target.value as "own" | "team" | "all";
                            setUsers((curr) => curr.map((item) => (item.id === u.id ? { ...item, access_scope } : item)));
                            const ok = await saveUser(u.id, { access_scope });
                            if (!ok) setUsers((curr) => curr.map((item) => (item.id === u.id ? { ...item, access_scope: prev } : item)));
                          }}>
                            <option value="own">Own records</option>
                            <option value="team">Team subtree</option>
                            <option value="all">All records</option>
                          </select>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" className={UI.secondaryButton} onClick={() => setAdvancedUserId(advancedUserId === u.id ? null : u.id)}>Advanced</button>
                          <button type="button" className={UI.secondaryButton} disabled={!u.is_active || u.role === "workspace_owner" || pwBusy || addBusy || Boolean(credential)} onClick={() => { setPwUser(u); setPwMessage(null); }}>Reset sign-in</button>
                          <button type="button" className={UI.secondaryButton} disabled={saving === u.id || u.role === "workspace_owner"} onClick={async () => {
                            const nextActive = !u.is_active;
                            if (!nextActive && !(await appConfirm(`Deactivate ${u.email}? They will be signed out immediately.`))) return;
                            const ok = await saveUser(u.id, { is_active: nextActive });
                            if (ok) setUsers((curr) => curr.map((item) => (item.id === u.id ? { ...item, is_active: nextActive } : item)));
                          }}>{u.is_active ? "Deactivate" : "Reactivate"}</button>
                        </div>
                      </div>

                      {u.role === "employee" && <EmployeeFeatureControls employeeId={u.id} features={EMPLOYEE_FEATURES.map((f) => ({ id: f.id, label: f.label, enabled: u.permissions[f.view] === true }))} canManage onUpdated={load} />}

                      {advancedUserId === u.id ? (
                        <div className="mt-3 border-t border-[var(--ats-border)] pt-3">
                          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm font-semibold">Module and action access ({Object.values(u.permissions || {}).filter(Boolean).length} enabled)</span>
                            <button type="button" disabled={saving === u.id || u.role === "workspace_owner"} className={UI.secondaryButton} onClick={async () => { if (!(await appConfirm(`Revoke all active sessions for ${u.email}?`))) return; await saveUser(u.id, { revoke_sessions: true }); }}>Revoke active sessions</button>
                          </div>
                          <div className="grid gap-3 lg:grid-cols-2">
                            {PERMISSION_CATALOG.map((mod) => (
                              <section key={mod.id} className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-3">
                                <div className="mb-2"><div className="text-sm font-semibold text-[var(--ats-text)]">{mod.label}</div><div className="text-xs text-[var(--ats-text-muted)]">{mod.description}</div></div>
                                <div className="space-y-1.5">
                                  {[...mod.view, ...mod.manage, ...(mod.advanced || [])].map((key) => (
                                    <label key={key} className="flex items-center justify-between gap-2 rounded-lg bg-[var(--ats-bg-panel)] px-2.5 py-2 text-xs">
                                      <span className="flex items-center gap-2">
                                        <input type="checkbox" checked={Boolean(u.permissions?.[key])} disabled={saving === u.id || u.role === "workspace_owner"} onChange={async (e) => {
                                          const allowed = e.target.checked;
                                          const prevAllowed = Boolean(u.permissions?.[key]);
                                          const prevSources = u.permission_sources;
                                          setUsers((curr) => curr.map((item) => (item.id === u.id ? { ...item, permissions: { ...item.permissions, [key]: allowed }, permission_sources: { ...item.permission_sources, [key]: "override" } } : item)));
                                          const ok = await saveUser(u.id, { permissions: { [key]: allowed } });
                                          if (!ok) setUsers((curr) => curr.map((item) => (item.id === u.id ? { ...item, permissions: { ...item.permissions, [key]: prevAllowed }, permission_sources: prevSources } : item)));
                                        }} />
                                        <span>{key.split(".").slice(1).join(" ").replace(/_/g, " ")}</span>
                                      </span>
                                      <span className="rounded-full border border-[var(--ats-border)] px-2 py-0.5 text-[10px] text-[var(--ats-text-muted)]">{u.permission_sources?.[key]?.replace(/_/g, " ") || "role template"}</span>
                                    </label>
                                  ))}
                                </div>
                              </section>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </article>
                  ))}
                  {users.length === 0 ? <div className="py-10 text-center text-sm text-[var(--ats-text-muted)]">No matching users found.</div> : null}
                </div>
              )}

              {/* Server-side Pagination */}
              {totalPages > 1 ? (
                <div className="mt-4 flex items-center justify-between border-t border-[var(--ats-border)] pt-3 text-xs text-[var(--ats-text-muted)]">
                  <span>Page {page + 1} of {totalPages} ({totalUsers} total users)</span>
                  <div className="flex gap-2">
                    <button type="button" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))} className={UI.secondaryButton}>Previous</button>
                    <button type="button" disabled={page + 1 >= totalPages} onClick={() => setPage((p) => p + 1)} className={UI.secondaryButton}>Next</button>
                  </div>
                </div>
              ) : null}
            </section>
          </>
        ) : null}
      </div>
    </AccessGate>
  );
}
