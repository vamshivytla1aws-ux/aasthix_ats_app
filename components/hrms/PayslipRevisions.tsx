"use client";
import React from "react";
import useSWR from "swr";
import { dashboardFetcher } from "@/lib/swrFetcher";

export default function PayslipRevisions({ payslipId }: { payslipId: number }) {
  const [open, setOpen] = React.useState(false);
  const { data, error } = useSWR<{
    revisions: { id: number; reason: string; revised_at: string }[];
  }>(open ? `/api/payslips/${payslipId}/revisions` : null, dashboardFetcher);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer underline">Previous versions</summary>
      {error ? (
        <p>Unable to load previous versions.</p>
      ) : !data ? (
        <p>Loading…</p>
      ) : !data.revisions.length ? (
        <p>No previous versions.</p>
      ) : (
        <ul>
          {data.revisions.map((r) => (
            <li key={r.id}>
              <a
                className="underline"
                href={`/api/payslips/${payslipId}/revisions?revisionId=${r.id}`}
              >
                Original PDF ·{" "}
                {new Date(r.revised_at).toLocaleDateString("en-IN")}
              </a>
              <p>{r.reason}</p>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
