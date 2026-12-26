"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Building2,
  MapPin,
  Layers,
  Users,
  Plus,
  AlertCircle,
  CheckCircle2,
  UserPlus,
  UserMinus,
  X,
  Shield,
} from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { UI } from "@/lib/ui";
import { APP_ROLES } from "@/lib/rbacConstants";

type OrgUnit = { id: number; name: string; code?: string | null; city?: string | null; user_count: number };
type UserGroup = {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  is_system: boolean;
  member_count: number;
  role_keys: string[];
};
type GroupMember = {
  id: number;
  full_name: string | null;
  email: string;
  role: string;
  is_active?: boolean;
};

const PRIMARY_GROUP_SLUGS = ["all_employees", "recruiting_team", "admins", "leadership"] as const;

const PRIMARY_BADGE_STYLE: Record<string, string> = {
  all_employees: "border-slate-300 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200",
  recruiting_team: "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300",
  admins: "border-teal-300 bg-teal-50 text-teal-800 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-300",
  leadership: "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300",
};

const PRIMARY_SUMMARY: Record<string, string> = {
  all_employees: "My HRMS self-service only (Profile, Documents, Payslips, Leave, Attendance, Timesheet).",
  recruiting_team: "Core Recruiting + own HRMS self-service. No Clients, Finance, or More modules.",
  admins: "Complete board access except deleting the workspace & owner-only controls.",
  leadership: "Full unrestricted workspace ownership, backups, security, and deletion.",
};

export default function EnterpriseOrgGroupsTab({ onChanged }: { onChanged?: () => void }) {
  const [departments, setDepartments] = useState<OrgUnit[]>([]);
  const [locations, setLocations] = useState<OrgUnit[]>([]);
  const [businessUnits, setBusinessUnits] = useState<OrgUnit[]>([]);
  const [groups, setGroups] = useState<UserGroup[]>([]);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [newOrgKind, setNewOrgKind] = useState<"department" | "location" | "business_unit">("department");
  const [newOrgName, setNewOrgName] = useState("");
  const [newOrgCode, setNewOrgCode] = useState("");

  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupDesc, setNewGroupDesc] = useState("");
  const [newGroupRole, setNewGroupRole] = useState("interviewer");
  const [busy, setBusy] = useState(false);

  const [activeGroup, setActiveGroup] = useState<UserGroup | null>(null);
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [availableUsers, setAvailableUsers] = useState<GroupMember[]>([]);
  const [memberSearch, setMemberSearch] = useState("");
  const [memberBusy, setMemberBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [orgRes, grpRes] = await Promise.all([
        apiFetchJson<{ departments: OrgUnit[]; locations: OrgUnit[]; business_units: OrgUnit[]; migration_required?: boolean }>("/api/admin/org"),
        apiFetchJson<{ groups: UserGroup[]; migration_required?: boolean }>("/api/admin/groups"),
      ]);
      setDepartments(orgRes.departments || []);
      setLocations(orgRes.locations || []);
      setBusinessUnits(orgRes.business_units || []);
      setGroups(grpRes.groups || []);
      setMigrationRequired(Boolean(orgRes.migration_required || grpRes.migration_required));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load org structure.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadGroupMembers = useCallback(async (group: UserGroup, search = "") => {
    setMemberBusy(true);
    setError(null);
    try {
      const qs = search.trim() ? `?q=${encodeURIComponent(search.trim())}` : "";
      const res = await apiFetchJson<{ members: GroupMember[]; available_users: GroupMember[] }>(
        `/api/admin/groups/${group.id}/members${qs}`
      );
      setMembers(res.members || []);
      setAvailableUsers(res.available_users || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load group members.");
    } finally {
      setMemberBusy(false);
    }
  }, []);

  async function openGroupMembers(group: UserGroup) {
    setActiveGroup(group);
    setMemberSearch("");
    await loadGroupMembers(group, "");
  }

  async function mutateMember(group: UserGroup, action: "add" | "remove", userId: number) {
    setMemberBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetchJson("/api/admin/groups", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          group_id: group.id,
          ...(action === "add" ? { add_user_ids: [userId] } : { remove_user_ids: [userId] }),
        }),
      });
      setNotice(action === "add" ? `Added user to ${group.name}.` : `Removed user from ${group.name}.`);
      await Promise.all([loadGroupMembers(group, memberSearch), load()]);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update group membership.");
    } finally {
      setMemberBusy(false);
    }
  }

  async function addOrg(e: React.FormEvent) {
    e.preventDefault();
    if (!newOrgName.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetchJson("/api/admin/org", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: newOrgKind, name: newOrgName.trim(), code: newOrgCode.trim() || undefined }),
      });
      setNewOrgName("");
      setNewOrgCode("");
      setNotice(`Added ${newOrgKind.replace("_", " ")} successfully.`);
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add org unit.");
    } finally {
      setBusy(false);
    }
  }

  async function addGroup(e: React.FormEvent) {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetchJson("/api/admin/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newGroupName.trim(),
          description: newGroupDesc.trim() || undefined,
          role_keys: newGroupRole ? [newGroupRole] : [],
        }),
      });
      setNewGroupName("");
      setNewGroupDesc("");
      setNotice("Created user group.");
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create group.");
    } finally {
      setBusy(false);
    }
  }

  if (migrationRequired) {
    return (
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
        <strong>Migration 0142 & 0145 required:</strong> Run <code>migrations/0142_enterprise_org_and_rbac.sql</code> and <code>migrations/0145_consolidate_access_groups.sql</code> to enable consolidated access groups.
      </div>
    );
  }

  const primaryGroups = PRIMARY_GROUP_SLUGS
    .map((slug) => groups.find((g) => g.slug === slug))
    .filter((g): g is UserGroup => Boolean(g));
  const secondaryGroups = groups.filter(
    (g) => !(PRIMARY_GROUP_SLUGS as readonly string[]).includes(g.slug)
  );

  return (
    <div className="space-y-5">
      {error ? (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
          {notice}
        </div>
      ) : null}

      {/* Primary Consolidated Access Groups */}
      <section className={UI.card}>
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-[#0f766e]" aria-hidden />
          <h2 className="text-base font-semibold text-[var(--ats-text)]">Primary Access Groups (4 Tiers)</h2>
        </div>
        <p className="mt-0.5 text-xs text-[var(--ats-text-muted)]">
          Manage who belongs to each canonical workspace tier. Group permissions inherit automatically (explicit user deny overrides always win).
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {primaryGroups.map((g) => (
            <div
              key={g.id}
              className={`flex flex-col justify-between rounded-2xl border p-4 ${PRIMARY_BADGE_STYLE[g.slug] || "border-[var(--ats-border)]"}`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold">{g.name}</span>
                  <span className="rounded-full bg-white/80 px-2 py-0.5 text-[11px] font-semibold text-slate-800 dark:bg-slate-900/70 dark:text-slate-100">
                    {g.member_count}
                  </span>
                </div>
                <p className="mt-1.5 text-xs leading-5 opacity-90">
                  {PRIMARY_SUMMARY[g.slug] || g.description}
                </p>
                <div className="mt-2 flex flex-wrap gap-1">
                  {g.role_keys.map((rk) => (
                    <span key={rk} className="rounded border border-current/25 px-1.5 py-0.5 font-mono text-[10px]">
                      {rk}
                    </span>
                  ))}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void openGroupMembers(g)}
                className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-current/25 bg-white/80 px-3 py-1.5 text-xs font-semibold text-slate-900 transition hover:bg-white dark:bg-slate-900/70 dark:text-slate-100 dark:hover:bg-slate-900"
              >
                <Users className="h-3.5 w-3.5" aria-hidden />
                Manage Members
              </button>
            </div>
          ))}
        </div>

        {/* Inline Manage Members Panel */}
        {activeGroup ? (
          <div className="mt-4 rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ats-border)] pb-3">
              <div>
                <h3 className="text-sm font-bold text-[var(--ats-text)]">
                  Manage Members — {activeGroup.name} ({members.length})
                </h3>
                <p className="text-xs text-[var(--ats-text-muted)]">
                  {PRIMARY_SUMMARY[activeGroup.slug] || activeGroup.description}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveGroup(null)}
                className="rounded-lg border border-[var(--ats-border)] p-1.5 text-[var(--ats-text-muted)] hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Close member panel"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>

            <div className="mt-3 grid gap-4 md:grid-cols-2">
              <div>
                <div className="mb-2 text-xs font-semibold text-[var(--ats-text)]">Current Members</div>
                <ul className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
                  {members.map((m) => (
                    <li
                      key={m.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--ats-border)] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[var(--ats-text)]">{m.full_name || m.email}</div>
                        <div className="truncate text-[11px] text-[var(--ats-text-muted)]">
                          {m.email} · {m.role}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={memberBusy}
                        onClick={() => void mutateMember(activeGroup, "remove", m.id)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-rose-200 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/30"
                      >
                        <UserMinus className="h-3 w-3" aria-hidden /> Remove
                      </button>
                    </li>
                  ))}
                  {!memberBusy && members.length === 0 ? (
                    <li className="text-xs text-[var(--ats-text-muted)]">No members in this group yet.</li>
                  ) : null}
                </ul>
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ats-text)]">Add Active Users</span>
                  <input
                    value={memberSearch}
                    onChange={(e) => {
                      const val = e.target.value;
                      setMemberSearch(val);
                      void loadGroupMembers(activeGroup, val);
                    }}
                    placeholder="Search name or email…"
                    className={`${UI.input} h-7 max-w-[180px] text-xs`}
                  />
                </div>
                <ul className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
                  {availableUsers.map((u) => (
                    <li
                      key={u.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--ats-border)] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[var(--ats-text)]">{u.full_name || u.email}</div>
                        <div className="truncate text-[11px] text-[var(--ats-text-muted)]">
                          {u.email} · {u.role}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={memberBusy}
                        onClick={() => void mutateMember(activeGroup, "add", u.id)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#0f766e] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-50"
                      >
                        <UserPlus className="h-3 w-3" aria-hidden /> Add
                      </button>
                    </li>
                  ))}
                  {!memberBusy && availableUsers.length === 0 ? (
                    <li className="text-xs text-[var(--ats-text-muted)]">No matching users to add.</li>
                  ) : null}
                </ul>
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* Secondary / Specialty Groups */}
      <section className={UI.card}>
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-indigo-500" aria-hidden />
          <h2 className="text-base font-semibold text-[var(--ats-text)]">Other & Custom Groups ({secondaryGroups.length})</h2>
        </div>
        <p className="mt-0.5 text-xs text-[var(--ats-text-muted)]">Optional specialty groups kept intact so existing HR/Manager/Interviewer users retain access.</p>

        <form onSubmit={addGroup} className="mt-4 flex flex-wrap items-end gap-2.5">
          <input required placeholder="Group name (e.g. Campus Panel)" value={newGroupName} onChange={(e) => setNewGroupName(e.target.value)} className={`${UI.input} flex-1 min-w-[180px]`} />
          <input placeholder="Description" value={newGroupDesc} onChange={(e) => setNewGroupDesc(e.target.value)} className={`${UI.input} flex-1 min-w-[180px]`} />
          <select value={newGroupRole} onChange={(e) => setNewGroupRole(e.target.value)} className={`${UI.select} w-44`}>
            {APP_ROLES.filter((r) => r !== "workspace_owner" && r !== "admin").map((r) => (
              <option key={r} value={r}>{r.replace(/_/g, " ")}</option>
            ))}
          </select>
          <button type="submit" disabled={busy} className={UI.primaryButton}>Create group</button>
        </form>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {secondaryGroups.map((g) => (
            <div key={g.id} className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[var(--ats-text)]">{g.name}</span>
                <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300">
                  {g.member_count} {g.member_count === 1 ? "member" : "members"}
                </span>
              </div>
              {g.description ? <p className="mt-1 text-xs text-[var(--ats-text-muted)]">{g.description}</p> : null}
              <div className="mt-2 flex items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1">
                  {g.role_keys.map((rk) => (
                    <span key={rk} className="rounded border border-[var(--ats-border)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ats-text-muted)]">
                      {rk}
                    </span>
                  ))}
                  {g.is_system ? <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200">system</span> : null}
                </div>
                <button
                  type="button"
                  onClick={() => void openGroupMembers(g)}
                  className="text-[11px] font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
                >
                  Members
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Org Structure */}
      <section className={UI.card}>
        <h2 className="text-base font-semibold text-[var(--ats-text)]">Departments, Locations & Business Units</h2>
        <p className="mt-0.5 text-xs text-[var(--ats-text-muted)]">Structured org units replace free-text labels so you can filter and bulk-manage 100–1,000+ employees.</p>

        <form onSubmit={addOrg} className="mt-4 flex flex-wrap items-end gap-2.5">
          <select value={newOrgKind} onChange={(e) => setNewOrgKind(e.target.value as typeof newOrgKind)} className={`${UI.select} w-44`}>
            <option value="department">Department</option>
            <option value="location">Location</option>
            <option value="business_unit">Business Unit</option>
          </select>
          <input required placeholder="Name (e.g. Engineering)" value={newOrgName} onChange={(e) => setNewOrgName(e.target.value)} className={`${UI.input} flex-1 min-w-[180px]`} />
          <input placeholder="Code (optional)" value={newOrgCode} onChange={(e) => setNewOrgCode(e.target.value)} className={`${UI.input} w-32`} />
          <button type="submit" disabled={busy} className={UI.primaryButton}>
            <Plus className="mr-1 inline h-3.5 w-3.5" aria-hidden /> Add
          </button>
        </form>

        <div className="mt-5 grid gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-[var(--ats-border)] p-3.5">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[var(--ats-text)]"><Building2 className="h-3.5 w-3.5" aria-hidden /> Departments ({departments.length})</div>
            <ul className="space-y-1 text-xs">
              {departments.map((d) => (
                <li key={d.id} className="flex justify-between gap-2 text-[var(--ats-text-muted)]">
                  <span className="truncate text-[var(--ats-text)]">{d.name}</span>
                  <span>{d.user_count} users</span>
                </li>
              ))}
              {departments.length === 0 ? <li className="text-[var(--ats-text-muted)]">None yet.</li> : null}
            </ul>
          </div>
          <div className="rounded-xl border border-[var(--ats-border)] p-3.5">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[var(--ats-text)]"><MapPin className="h-3.5 w-3.5" aria-hidden /> Locations ({locations.length})</div>
            <ul className="space-y-1 text-xs">
              {locations.map((l) => (
                <li key={l.id} className="flex justify-between gap-2 text-[var(--ats-text-muted)]">
                  <span className="truncate text-[var(--ats-text)]">{l.name}</span>
                  <span>{l.user_count} users</span>
                </li>
              ))}
              {locations.length === 0 ? <li className="text-[var(--ats-text-muted)]">None yet.</li> : null}
            </ul>
          </div>
          <div className="rounded-xl border border-[var(--ats-border)] p-3.5">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[var(--ats-text)]"><Layers className="h-3.5 w-3.5" aria-hidden /> Business Units ({businessUnits.length})</div>
            <ul className="space-y-1 text-xs">
              {businessUnits.map((b) => (
                <li key={b.id} className="flex justify-between gap-2 text-[var(--ats-text-muted)]">
                  <span className="truncate text-[var(--ats-text)]">{b.name}</span>
                  <span>{b.user_count} users</span>
                </li>
              ))}
              {businessUnits.length === 0 ? <li className="text-[var(--ats-text-muted)]">None yet.</li> : null}
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
