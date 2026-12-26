"use client";

import React, { useCallback, useEffect, useState } from "react";
import { ShieldCheck, Plus, AlertCircle, CheckCircle2 } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { UI } from "@/lib/ui";
import { PERMISSION_CATALOG } from "@/lib/permissionCatalog";

type RoleItem = {
  id: number;
  role_key: string;
  display_name: string;
  description: string | null;
  is_system: boolean;
  effective_permissions: string[];
};

export default function EnterpriseRolesTab() {
  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [description, setDescription] = useState("");
  const [selectedPerms, setSelectedPerms] = useState<Set<string>>(new Set(["dashboard.view", "interviews.view", "candidates.view"]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetchJson<{ roles: RoleItem[]; migration_required?: boolean }>("/api/admin/roles");
      setRoles(res.roles || []);
      setMigrationRequired(Boolean(res.migration_required));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load roles.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function togglePerm(key: string) {
    setSelectedPerms((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function createRole(e: React.FormEvent) {
    e.preventDefault();
    if (!displayName.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetchJson("/api/admin/roles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          display_name: displayName.trim(),
          description: description.trim() || undefined,
          permission_keys: [...selectedPerms],
        }),
      });
      setDisplayName("");
      setDescription("");
      setNotice("Custom role template created.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create role.");
    } finally {
      setBusy(false);
    }
  }

  if (migrationRequired) {
    return (
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
        Run <code>node scripts/migrateEnterpriseAccess.mjs --apply</code> to enable custom role templates.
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
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-teal-600" aria-hidden />
          <h2 className="text-base font-semibold text-[var(--ats-text)]">System & Custom Role Templates ({roles.length})</h2>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {roles.map((r) => (
            <div key={r.id} className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[var(--ats-text)]">{r.display_name}</span>
                <span className="rounded-full border border-[var(--ats-border)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ats-text-muted)]">
                  {r.is_system ? "system" : "custom"}
                </span>
              </div>
              <p className="mt-1 text-xs text-[var(--ats-text-muted)]">{r.description || "Custom template"}</p>
              <div className="mt-2 font-mono text-[10px] text-[var(--ats-text-muted)]">
                {r.role_key} · {r.effective_permissions.length} capabilities
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className={UI.card}>
        <h2 className="text-base font-semibold text-[var(--ats-text)]">Create Custom Role Template</h2>
        <form onSubmit={createRole} className="mt-3 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <input required placeholder="Role name (e.g. Finance Reviewer)" value={displayName} onChange={(e) => setDisplayName(e.target.value)} className={UI.input} />
            <input placeholder="Description" value={description} onChange={(e) => setDescription(e.target.value)} className={UI.input} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {PERMISSION_CATALOG.map((mod) => (
              <div key={mod.id} className="rounded-xl border border-[var(--ats-border)] p-3">
                <div className="mb-1.5 text-xs font-semibold text-[var(--ats-text)]">{mod.label}</div>
                <div className="space-y-1">
                  {[...mod.view, ...mod.manage].map((k) => (
                    <label key={k} className="flex items-center gap-1.5 text-[11px] text-[var(--ats-text-muted)]">
                      <input type="checkbox" checked={selectedPerms.has(k)} onChange={() => togglePerm(k)} />
                      <span>{k.split(".").slice(1).join(" ").replace(/_/g, " ")}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <button type="submit" disabled={busy} className={UI.primaryButton}>
            <Plus className="mr-1 inline h-3.5 w-3.5" aria-hidden />
            {busy ? "Creating..." : "Create role template"}
          </button>
        </form>
      </section>
    </div>
  );
}
