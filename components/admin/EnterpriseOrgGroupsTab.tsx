"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Building2, MapPin, Layers, Users, Plus, AlertCircle, CheckCircle2 } from "lucide-react";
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
        <strong>Migration 0142 required:</strong> Run <code>node scripts/migrateEnterpriseAccess.mjs --apply</code> (or apply <code>migrations/0142_enterprise_org_and_rbac.sql</code>) to enable Departments, Locations, Business Units, and User Groups.
      </div>
    );
  }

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

      <section className={UI.card}>
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-indigo-500" aria-hidden />
          <h2 className="text-base font-semibold text-[var(--ats-text)]">User Groups ({groups.length})</h2>
        </div>
        <p className="mt-0.5 text-xs text-[var(--ats-text-muted)]">Members inherit group role permissions automatically (explicit user deny overrides always win).</p>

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
          {groups.map((g) => (
            <div key={g.id} className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[var(--ats-text)]">{g.name}</span>
                <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300">
                  {g.member_count} {g.member_count === 1 ? "member" : "members"}
                </span>
              </div>
              {g.description ? <p className="mt-1 text-xs text-[var(--ats-text-muted)]">{g.description}</p> : null}
              <div className="mt-2 flex flex-wrap gap-1">
                {g.role_keys.map((rk) => (
                  <span key={rk} className="rounded border border-[var(--ats-border)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ats-text-muted)]">
                    {rk}
                  </span>
                ))}
                {g.is_system ? <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200">system</span> : null}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
