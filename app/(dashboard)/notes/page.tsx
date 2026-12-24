"use client";

import React, { useMemo } from "react";
import AccessGate from "@/components/AccessGate";
import TeamNotesBoard from "@/components/notes/TeamNotesBoard";
import { useAuthSession } from "@/lib/useAuthSession";

export default function NotesPage() {
  const { data: session } = useAuthSession();

  const { canManage, isElevatedAdmin, currentUserId } = useMemo(() => {
    if (!session) return { canManage: false, isElevatedAdmin: false, currentUserId: null };
    const role = String(session.user?.role || "").toLowerCase();
    const elevated = role === "admin" || role === "workspace_owner" || role === "owner";
    const manage = elevated || session.permissions?.["pipeline.manage"] === true;
    const uid = session.user?.id ? Number(session.user.id) : null;
    return { canManage: manage, isElevatedAdmin: elevated, currentUserId: uid };
  }, [session]);

  return (
    <AccessGate permissionKey="pipeline.view">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              Team notes
            </h1>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              Shared follow-ups across Follow-up, Team sync, and Done. Private notes are visible only to their author.
            </p>
          </div>
          {!canManage ? (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-200">
              View-only — editing requires{" "}
              <code className="rounded bg-amber-100 px-1 text-[11px] dark:bg-amber-900/50">
                pipeline.manage
              </code>
            </span>
          ) : null}
        </div>

        <TeamNotesBoard
          canManage={canManage}
          currentUserId={currentUserId}
          isElevatedAdmin={isElevatedAdmin}
        />
      </div>
    </AccessGate>
  );
}
