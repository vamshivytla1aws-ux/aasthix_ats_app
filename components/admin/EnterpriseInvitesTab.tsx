"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Mail, Upload, AlertCircle, CheckCircle2 } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { UI } from "@/lib/ui";
import { INVITE_ROLES } from "@/lib/rbacConstants";

type InviteRow = {
  id: number;
  email: string;
  role: string;
  access_scope: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  sent_at: string | null;
  delivery_error: string | null;
};

type BulkResult = {
  email: string;
  status: "created" | "skipped" | "failed";
  reason?: string;
  email_sent?: boolean;
};

export default function EnterpriseInvitesTab() {
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [total, setTotal] = useState(0);
  const [csvText, setCsvText] = useState("");
  const [defaultRole, setDefaultRole] = useState("employee");
  const [defaultScope, setDefaultScope] = useState<"own" | "team" | "all">("own");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<BulkResult[] | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetchJson<{ invites: InviteRow[]; total?: number }>("/api/admin/invites?limit=50&offset=0");
      setInvites(res.invites || []);
      setTotal(res.total ?? (res.invites?.length || 0));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load invites.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function parseCsv(text: string) {
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.toLowerCase().startsWith("email"))
      .map((line) => {
        const [email, role, scope] = line.split(",").map((c) => c.trim());
        return {
          email,
          role: role || defaultRole,
          access_scope: (["own", "team", "all"].includes(scope || "") ? scope : defaultScope) as "own" | "team" | "all",
        };
      })
      .filter((e) => e.email && e.email.includes("@"));
  }

  async function submitBulk(e: React.FormEvent) {
    e.preventDefault();
    const entries = parseCsv(csvText);
    if (entries.length === 0) {
      setError("Paste at least one valid email address (format: email, role, scope).");
      return;
    }
    setBusy(true);
    setError(null);
    setResults(null);
    try {
      const res = await apiFetchJson<{ results: BulkResult[] }>("/api/admin/invites/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries, default_role: defaultRole, default_scope: defaultScope, send_emails: true }),
      });
      setResults(res.results || []);
      setCsvText("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bulk invite failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
  }

  return (
    <div className="space-y-5">
      {error ? (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
          {error}
        </div>
      ) : null}

      <section className={UI.card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--ats-text)]">
              <Mail className="h-4 w-4 text-indigo-500" aria-hidden />
              Bulk CSV Invites (up to 100 at once)
            </h2>
            <p className="text-xs text-[var(--ats-text-muted)]">
              One per line: <code>email, role, scope</code> (e.g. <code>priya@aasthix.com, interviewer, own</code>). Sends expiring invite links.
            </p>
          </div>
          <label className={`${UI.secondaryButton} cursor-pointer text-xs`}>
            <Upload className="mr-1 inline h-3.5 w-3.5" aria-hidden />
            Upload CSV
            <input type="file" accept=".csv,.txt" className="hidden" onChange={(e) => void handleFileUpload(e)} />
          </label>
        </div>

        <form onSubmit={submitBulk} className="mt-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-[var(--ats-text-muted)]">
              Default Role
              <select value={defaultRole} onChange={(e) => setDefaultRole(e.target.value)} className={`${UI.select} mt-1`}>
                {INVITE_ROLES.map((r) => (
                  <option key={r} value={r}>{r.replace(/_/g, " ")}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-[var(--ats-text-muted)]">
              Default Scope
              <select value={defaultScope} onChange={(e) => setDefaultScope(e.target.value as typeof defaultScope)} className={`${UI.select} mt-1`}>
                <option value="own">Own records</option>
                <option value="team">Team subtree</option>
                <option value="all">All records</option>
              </select>
            </label>
          </div>
          <textarea
            rows={5}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder={"priya@aasthix.com, interviewer, own\narjun@aasthix.com, recruiter, team\nneha@aasthix.com"}
            className={`${UI.input} font-mono text-xs`}
          />
          <button type="submit" disabled={busy} className={UI.primaryButton}>
            {busy ? "Sending invites..." : "Send bulk invites"}
          </button>
        </form>

        {results ? (
          <div className="mt-4 rounded-xl border border-[var(--ats-border)] p-3 text-xs">
            <div className="mb-2 flex items-center gap-1.5 font-semibold text-[var(--ats-text)]">
              <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-hidden />
              Batch summary ({results.filter((r) => r.status === "created").length} created, {results.filter((r) => r.status === "skipped").length} skipped)
            </div>
            <ul className="max-h-40 space-y-1 overflow-y-auto">
              {results.map((r) => (
                <li key={r.email} className="flex justify-between gap-2 text-[var(--ats-text-muted)]">
                  <span>{r.email}</span>
                  <span className={r.status === "created" ? "text-emerald-600" : r.status === "failed" ? "text-rose-600" : "text-amber-600"}>
                    {r.status}{r.reason ? ` (${r.reason})` : r.email_sent ? " · emailed" : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <section className={UI.card}>
        <h2 className="text-base font-semibold text-[var(--ats-text)]">Recent Invitations ({total})</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="min-w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--ats-border)] text-[var(--ats-text-muted)]">
                <th className="py-2 pr-4">Email</th>
                <th className="py-2 pr-4">Role</th>
                <th className="py-2 pr-4">Scope</th>
                <th className="py-2 pr-4">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--ats-border)]">
              {invites.map((inv) => {
                const status = inv.accepted_at ? "Accepted" : inv.revoked_at ? "Revoked" : new Date(inv.expires_at).getTime() < Date.now() ? "Expired" : "Pending";
                return (
                  <tr key={inv.id}>
                    <td className="py-2 pr-4 font-medium text-[var(--ats-text)]">{inv.email}</td>
                    <td className="py-2 pr-4 text-[var(--ats-text-muted)]">{inv.role.replace(/_/g, " ")}</td>
                    <td className="py-2 pr-4 text-[var(--ats-text-muted)]">{inv.access_scope}</td>
                    <td className="py-2 pr-4">{status}</td>
                  </tr>
                );
              })}
              {invites.length === 0 ? (
                <tr><td colSpan={4} className="py-6 text-center text-[var(--ats-text-muted)]">No invitations found.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
