"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import ModulePageFrame from "@/components/enterprise/ModulePageFrame";
import { UI } from "@/lib/ui";
import ClientModal, { type ClientRow } from "@/components/ClientModal";
import useSWR from "swr";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { apiFetchJson } from "@/lib/apiClient";
import { sanitizeHttpUrl } from "@/lib/security";
import ClientPortalAndFeesPanel from "@/components/clients/ClientPortalAndFeesPanel";

function formatClientDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(t));
}

function MetricTile({ label, value }: { label: string; value: string }) {
  return (
    <div className={UI.enterprise.metricCard}>
      <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--ats-text-soft)]">{label}</div>
      <div className="mt-2 text-xl font-semibold tracking-tight text-[var(--ats-text)]">{value}</div>
    </div>
  );
}

export default function ClientDetailPage() {
  const params = useParams<{ id: string }>();
  const clientId = Number(params?.id);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const { data: session } = useSWR<{ permissions?: Record<string, boolean> }>("/api/auth/me", dashboardFetcher);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetchJson<any>(`/api/clients/${clientId}`);
      setData(res);
    } catch (problem) {
      setData(null);
      setError(problem instanceof Error ? problem.message : "Could not load client.");
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => {
    if (Number.isSafeInteger(clientId) && clientId > 0) void load();
  }, [clientId, load]);

  const contacts = useMemo(() => data?.client?.contacts || [], [data?.client?.contacts]);

  if (!Number.isSafeInteger(clientId) || clientId < 1) {
    return (
      <ModulePageFrame title="Client" subtitle="Invalid client id">
        <div className={`${UI.enterprise.elevatedCard} p-6 text-sm text-[var(--ats-text-muted)]`}>Invalid client id.</div>
      </ModulePageFrame>
    );
  }

  if (loading) {
    return (
      <ModulePageFrame title="Client" subtitle="Loading account intelligence">
        <div className={`${UI.enterprise.elevatedCard} p-6`}>
          <div className="h-8 w-56 animate-pulse rounded bg-[var(--ats-border-subtle)]" />
          <div className="mt-4 h-44 animate-pulse rounded-2xl bg-[var(--ats-border-subtle)]" />
        </div>
      </ModulePageFrame>
    );
  }

  if (!data?.client) {
    return (
      <ModulePageFrame title="Client" subtitle="Could not open this client">
        <div className={`${UI.enterprise.elevatedCard} p-6`}>
          <p role="alert" className="mb-3 text-sm">{error || "Client unavailable."}</p>
          <button type="button" className={UI.secondaryButton + " mr-3"} onClick={() => void load()}>Retry</button>
          <Link href="/clients" className="text-sm font-semibold text-[var(--ats-primary)] hover:underline">
            Back to clients
          </Link>
        </div>
      </ModulePageFrame>
    );
  }

  const c = data.client;

  return (
    <ModulePageFrame
      title={c.name}
      subtitle={[c.industry || "Industry not set", c.service_type || "Service type not set"].join(" · ")}
      metrics={
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3 py-1 text-xs font-semibold text-[var(--ats-text)]">
            {c.status || "Active"}
          </span>
          <span className="rounded-full border border-[color:rgb(37_99_235_/_0.18)] bg-[color:rgb(37_99_235_/_0.1)] px-3 py-1 text-xs font-semibold text-[var(--ats-primary)]">
            {contacts.length} contact{contacts.length === 1 ? "" : "s"}
          </span>
        </div>
      }
      actions={
        <div className="flex flex-wrap gap-2">
          {session?.permissions?.["vendors.manage"] && <button type="button" className={UI.primaryButton} onClick={() => setEditing(true)}>Edit client</button>}
          <Link href="/clients" className={UI.secondaryButton + " py-2 text-sm"}>Back to clients</Link>
        </div>
      }
    >
      <ClientModal open={editing} mode="edit" initial={c as ClientRow} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void load(); }} />
      <div className="space-y-5">
        <div className="grid gap-4 lg:grid-cols-4">
          <MetricTile label="Website" value={c.website ? "Available" : "Not set"} />
          <MetricTile label="Invoice days" value={c.invoice_days || "—"} />
          <MetricTile label="Agreement" value={c.agreement_enabled ? "Enabled" : "Disabled"} />
          <MetricTile label="Renewal notice" value={`${c.renewal_notice_days ?? 30} days`} />
        </div>

        <div className="grid gap-5 lg:grid-cols-[1.2fr_0.8fr]">
          <section className={`${UI.enterprise.elevatedCard} p-6`}>
            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--ats-text-soft)]">
              Account profile
            </div>
            <dl className="mt-4 grid gap-4 md:grid-cols-2">
              <div>
                <dt className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--ats-text-soft)]">Website</dt>
                <dd className="mt-1 text-sm text-[var(--ats-text)]">
                  {c.website ? (
                    sanitizeHttpUrl(c.website) ? (
                      <a className="font-medium text-[var(--ats-primary)] hover:underline" href={sanitizeHttpUrl(c.website)!} target="_blank" rel="noopener noreferrer">
                        {c.website}
                      </a>
                    ) : (
                      <span>{c.website}</span>
                    )
                  ) : (
                    "—"
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--ats-text-soft)]">Commercials</dt>
                <dd className="mt-1 text-sm text-[var(--ats-text)]">{c.commercials || "—"}</dd>
              </div>
              <div className="md:col-span-2">
                <dt className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--ats-text-soft)]">Address</dt>
                <dd className="mt-1 whitespace-pre-wrap text-sm text-[var(--ats-text)]">{c.address || "—"}</dd>
              </div>
              <div className="md:col-span-2">
                <dt className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--ats-text-soft)]">Additional notes</dt>
                <dd className="mt-1 whitespace-pre-wrap text-sm text-[var(--ats-text)]">{c.remarks || "—"}</dd>
              </div>
            </dl>
          </section>

          <section id="agreement" className={`${UI.enterprise.elevatedCard} p-6`}>
            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--ats-text-soft)]">
              Agreement window
            </div>
            <div className="mt-4 space-y-3">
              <div className="rounded-2xl border border-[var(--ats-border-subtle)] bg-[var(--ats-bg-panel)] px-4 py-3">
                <div className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--ats-text-soft)]">Start</div>
                <div className="mt-1 text-sm font-semibold text-[var(--ats-text)]">{formatClientDate(c.agreement_start_date)}</div>
              </div>
              <div className="rounded-2xl border border-[var(--ats-border-subtle)] bg-[var(--ats-bg-panel)] px-4 py-3">
                <div className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--ats-text-soft)]">End</div>
                <div className="mt-1 text-sm font-semibold text-[var(--ats-text)]">{formatClientDate(c.agreement_end_date)}</div>
              </div>
            </div>
          </section>
        </div>

        <section className={`${UI.enterprise.elevatedCard} p-6`}>
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--ats-text-soft)]">SPOC contacts</div>
              <div className="mt-1 text-sm text-[var(--ats-text-muted)]">Primary client-side relationships and delivery contacts.</div>
            </div>
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {contacts.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-6 text-sm text-[var(--ats-text-muted)]">
                No contacts added yet.
              </div>
            ) : (
              contacts.map((sp: any) => (
                <div key={sp.id || sp.email || sp.name} className="rounded-2xl border border-[var(--ats-border-subtle)] bg-[var(--ats-bg-panel)] p-4">
                  <div className="text-base font-semibold text-[var(--ats-text)]">{sp.name}</div>
                  <div className="mt-1 text-sm text-[var(--ats-text-muted)]">
                    {sp.email || "—"}
                    {sp.phone ? ` · ${sp.phone}` : ""}
                  </div>
                  {sp.designation ? (
                    <div className="mt-2 inline-flex rounded-full border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-2.5 py-1 text-xs font-semibold text-[var(--ats-text-muted)]">
                      {sp.designation}
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </section>
        <section className={`${UI.enterprise.elevatedCard} p-6`}>
          <h2 className="font-semibold">Related jobs</h2>
          {data.jobs?.length ? <ul className="mt-3 divide-y divide-[var(--ats-border)]">
            {data.jobs.map((job: { id: number; title: string; status: string; location: string }) => (
              <li key={job.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <Link className="font-medium text-[var(--ats-primary)] hover:underline" href={`/jobs/${job.id}`}>{job.title}</Link>
                <span>{[job.status, job.location].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ul> : <p className="mt-2 text-sm text-[var(--ats-text-muted)]">No visible jobs are linked to this client.</p>}
        </section>
        <section className={`${UI.enterprise.elevatedCard} p-6`}>
          <h2 className="font-semibold">Candidates applied</h2>
          {data.candidates_applied?.length ? <ul className="mt-3 divide-y divide-[var(--ats-border)]">
            {data.candidates_applied.map((row: { application_id: number; candidate_id: number; full_name?: string; candidate_name?: string; job_title?: string; stage?: string }) => (
              <li key={row.application_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <Link className="font-medium text-[var(--ats-primary)] hover:underline" href={`/candidates/${row.candidate_id}?application=${row.application_id}`}>
                  {row.full_name || row.candidate_name || `Candidate #${row.candidate_id}`}
                </Link>
                <span className="text-[var(--ats-text-muted)]">{[row.job_title, row.stage].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ul> : <p className="mt-2 text-sm text-[var(--ats-text-muted)]">No visible candidates have applied to this client&apos;s jobs yet.</p>}
        </section>
        <ClientPortalAndFeesPanel
          clientId={clientId}
          canManage={Boolean(session?.permissions?.["vendors.manage"])}
        />
      </div>
    </ModulePageFrame>
  );
}
