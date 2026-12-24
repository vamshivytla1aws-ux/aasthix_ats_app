"use client";

import React from "react";
import { Download } from "lucide-react";
import { formatDateTimeIST, type OnboardingPacket } from "@/components/candidate/profileTypes";

export default function CandidateOnboardingTab({ packets }: { packets: OnboardingPacket[] }) {
  if (packets.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-950/30 dark:text-slate-400">
        No onboarding packet sent yet. Use the Selected stage card action “Send onboarding link” in the Pipeline.
      </div>
    );
  }

  return (
    <ul className="space-y-3">
      {packets.map((p) => (
        <li
          key={p.id}
          className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900/50"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Packet #{p.id} · {p.job_title || "Role"}
            </div>
            <span className="rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold capitalize text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
              {p.status.replace(/_/g, " ")}
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Sent: {formatDateTimeIST(p.created_at)} IST
            {p.submitted_at ? ` · Submitted: ${formatDateTimeIST(p.submitted_at)} IST` : ""}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <a
              href={`/api/onboarding/${p.id}/export-pdf`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Download className="h-3.5 w-3.5" aria-hidden />
              Export onboarding PDF
            </a>
            <a
              href={`/api/onboarding/${p.id}/documents-zip`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Download className="h-3.5 w-3.5" aria-hidden />
              Download docs ZIP
            </a>
          </div>
        </li>
      ))}
    </ul>
  );
}
