"use client";

import React, { useCallback, useMemo, useState } from "react";
import useSWR from "swr";
import { Plus, Trash2 } from "lucide-react";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import { initialsFromName } from "@/components/jobs/jobTypes";
import { appConfirm } from "@/components/ui/ConfirmProvider";

type TeamMember = {
  id: number;
  job_id: number;
  user_id: number;
  role: string;
  created_at: string;
  user_email?: string;
  user_name?: string;
};

type UserOption = { id: number; full_name: string; email: string };

const ROLE_LABELS: Record<string, string> = {
  hiring_manager: "Hiring Manager",
  recruiter: "Recruiter",
  coordinator: "Coordinator",
  sourcer: "Sourcer",
  observer: "Observer",
};

const ROLES = ["hiring_manager", "recruiter", "coordinator", "sourcer", "observer"] as const;

export default function JobTeamPanel({
  jobId,
  canManage,
  onToast,
}: {
  jobId: number;
  canManage: boolean;
  onToast?: (message: string, variant: "success" | "error") => void;
}) {
  const { data, error: membersError, isLoading, mutate } = useSWR<{ members: TeamMember[] }>(
    `/api/job-team?job_id=${jobId}`,
    (url: string) => apiFetchJson<{ members: TeamMember[] }>(url)
  );

  const { data: usersData, error: usersError } = useSWR<{ users: UserOption[] }>(
    canManage ? "/api/job-team/assignable-users" : null,
    (url: string) => apiFetchJson<{ users: UserOption[] }>(url),
    { revalidateOnFocus: false }
  );

  const members = useMemo(() => data?.members ?? [], [data?.members]);
  const users = usersData?.users ?? [];

  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [addUserId, setAddUserId] = useState("");
  const [addRole, setAddRole] = useState<string>("recruiter");

  const toast = useCallback((msg: string, v: "success" | "error") => onToast?.(msg, v), [onToast]);

  const addMember = useCallback(async () => {
    const uid = Number(addUserId);
    if (!uid || !addRole) return;
    if (members.some((m) => m.user_id === uid && m.role === addRole)) {
      toast("That user already holds that role on this job.", "error");
      return;
    }
    setBusy(true);
    try {
      await apiFetchJson("/api/job-team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: jobId, user_id: uid, role: addRole }),
      });
      toast(`Added ${ROLE_LABELS[addRole] ?? addRole}.`, "success");
      setAddUserId("");
      setAdding(false);
      void mutate();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Failed to add member", "error");
    } finally {
      setBusy(false);
    }
  }, [jobId, addUserId, addRole, members, mutate, toast]);

  const removeMember = useCallback(
    async (member: TeamMember) => {
      if (!(await appConfirm(`Remove ${member.user_name || member.user_email || "this member"} from the hiring team?`))) return;
      setBusy(true);
      try {
        await apiFetchJson("/api/job-team", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: member.id }),
        });
        toast(`Removed ${member.user_name || member.user_email || "member"}.`, "success");
        void mutate();
      } catch (e) {
        toast(e instanceof ApiError ? e.message : "Failed to remove member", "error");
      } finally {
        setBusy(false);
      }
    },
    [mutate, toast]
  );

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
          Hiring Team <span className="font-normal text-slate-500">({members.length})</span>
        </h3>
      </div>

      {membersError ? (
        <p className="mt-2 text-xs text-rose-600 dark:text-rose-400">Could not load hiring team.</p>
      ) : isLoading ? (
        <div className="mt-3 h-8 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" />
      ) : members.length === 0 ? (
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">No extra team members assigned yet.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {members.map((m) => (
            <li key={m.id} className="flex items-center gap-2.5 text-xs">
              <div className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-teal-50 text-[10px] font-bold text-[#0f766e] dark:bg-teal-950/60 dark:text-teal-300">
                {initialsFromName(m.user_name || m.user_email)}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold text-slate-800 dark:text-slate-200">
                  {m.user_name || m.user_email || `User #${m.user_id}`}
                </div>
              </div>
              <span className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {ROLE_LABELS[m.role] ?? m.role}
              </span>
              {canManage ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void removeMember(m)}
                  className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:hover:bg-rose-950/40"
                  aria-label={`Remove ${m.user_name || m.user_email}`}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canManage ? (
        adding ? (
          <div className="mt-3 space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
            {usersError ? (
              <p className="text-[11px] text-rose-600">Could not load user directory.</p>
            ) : null}
            <select
              value={addUserId}
              onChange={(e) => setAddUserId(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <option value="">Select user…</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.full_name} ({u.email})
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <select
                value={addRole}
                onChange={(e) => setAddRole(e.target.value)}
                className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy || !addUserId}
                onClick={() => void addMember()}
                className="rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-50"
              >
                {busy ? "Adding…" : "Add"}
              </button>
              <button
                type="button"
                onClick={() => setAdding(false)}
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            Add member
          </button>
        )
      ) : null}
    </div>
  );
}
