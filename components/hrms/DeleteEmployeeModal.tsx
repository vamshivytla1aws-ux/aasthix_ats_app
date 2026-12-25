"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, ShieldAlert, Trash2, X } from "lucide-react";
import ViewportPortal from "@/components/ui/ViewportPortal";
import { apiFetchJson } from "@/lib/apiClient";
import type { EmployeeDeleteInspection } from "@/lib/hrms/employeePermanentDelete";

export type DeleteModalEmployee = {
  id: number;
  full_name: string;
  email: string;
  employee_code?: string;
  employment_status?: string;
};

export default function DeleteEmployeeModal({
  employee,
  onClose,
  onDeleted,
  onDeactivateInstead,
}: {
  employee: DeleteModalEmployee | null;
  onClose: () => void;
  onDeleted: (deleted: DeleteModalEmployee) => void;
  onDeactivateInstead?: (employee: DeleteModalEmployee) => void;
}) {
  const [inspection, setInspection] = useState<EmployeeDeleteInspection | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmEmail, setConfirmEmail] = useState("");
  const [purgeConfirmed, setPurgeConfirmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!employee) {
      setInspection(null);
      setLoadError(null);
      setConfirmEmail("");
      setPurgeConfirmed(false);
      setSubmitError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setLoadError(null);
    setSubmitError(null);
    setConfirmEmail("");
    setPurgeConfirmed(false);
    setInspection(null);
    apiFetchJson<EmployeeDeleteInspection>(`/api/hrms/employees/${employee.id}/permanent`)
      .then((data) => {
        if (!alive) return;
        setInspection(data);
      })
      .catch((err) => {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : "Failed to inspect employee records.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [employee]);

  useEffect(() => {
    if (!employee) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !deleting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [employee, deleting, onClose]);

  if (!employee) return null;

  const expectedEmail = (inspection?.target.email || employee.email || "").trim().toLowerCase();
  const emailMatches = expectedEmail.length > 0 && confirmEmail.trim().toLowerCase() === expectedEmail;
  const isCleanDelete = Boolean(inspection?.can_delete);
  const isForceDelete = Boolean(inspection && !inspection.can_delete && inspection.can_force_delete);
  const isHardBlocked = Boolean(inspection && !inspection.can_delete && !inspection.can_force_delete);
  const canConfirm = Boolean(
    !deleting &&
      emailMatches &&
      (isCleanDelete || (isForceDelete && purgeConfirmed)),
  );

  async function handleConfirmDelete() {
    if (!employee || !canConfirm) return;
    setDeleting(true);
    setSubmitError(null);
    try {
      await apiFetchJson(`/api/hrms/employees/${employee.id}/permanent`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmEmail: confirmEmail.trim(),
          purgeLinkedRecords: isForceDelete && purgeConfirmed,
        }),
      });
      onDeleted(employee);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Failed to permanently delete employee.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <ViewportPortal onClose={() => { if (!deleting) onClose(); }}>
      <div className="fixed inset-0 z-[var(--ats-layer-dialog,120)] flex items-center justify-center p-4">
        <button
          type="button"
          className="absolute inset-0 bg-black/55"
          aria-label="Close delete confirmation"
          onClick={() => !deleting && onClose()}
        />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-employee-title"
          className="relative z-10 w-full max-w-lg rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-6 shadow-2xl"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-rose-200 bg-rose-50 text-rose-700">
                <Trash2 className="h-5 w-5" aria-hidden />
              </div>
              <div>
                <h2 id="delete-employee-title" className="text-base font-bold text-[var(--ats-text)]">
                  Permanently delete employee
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ats-text-muted)]">
                  {employee.full_name}
                  {employee.employee_code ? ` · ${employee.employee_code}` : ""} · {employee.email}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={deleting}
              aria-label="Close"
              className="rounded-lg border border-[var(--ats-border)] p-1.5 text-[var(--ats-text-muted)] transition hover:bg-[var(--ats-bg-panel)] disabled:opacity-50"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>

          <div className="mt-5 space-y-4">
            {loading ? (
              <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-4 py-5 text-sm text-[var(--ats-text-muted)]">
                Checking linked finance, payroll, HR, and audit records…
              </div>
            ) : loadError ? (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                {loadError}
              </div>
            ) : isHardBlocked && inspection ? (
              <div className="space-y-3">
                <div role="alert" className="flex gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <div>
                    <div className="font-semibold">Permanent deletion is blocked</div>
                    <p className="mt-1 text-xs leading-relaxed">
                      {inspection.blocked_reason}
                    </p>
                  </div>
                </div>
                {inspection.hard_blockers.length > 0 ? (
                  <div className="max-h-48 overflow-y-auto rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3">
                    <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--ats-text-soft)]">
                      Protected records preventing deletion
                    </div>
                    <ul className="space-y-1.5 text-xs">
                      {inspection.hard_blockers.map((b) => (
                        <li key={b.key} className="flex items-center justify-between gap-2 text-[var(--ats-text)]">
                          <span>{b.label}</span>
                          <span className="rounded-md border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-2 py-0.5 font-semibold tabular-nums">
                            {b.count}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : inspection ? (
              <div className="space-y-3">
                <div className="flex gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-800">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <div>
                    {isForceDelete ? (
                      <>
                        This employee has linked per-employee records below. Deleting them is{" "}
                        <strong>irreversible</strong> and will also wipe those records (only the audit log entry
                        remains). Protected company finance books and approved/locked payroll runs are not affected.
                      </>
                    ) : (
                      <>
                        This action is <strong>irreversible</strong>. No finance, payroll, payslip, or HR compliance
                        records are linked to this account. The deletion event will be recorded in the audit log.
                      </>
                    )}
                  </div>
                </div>

                {isForceDelete && inspection.purgeable_records.length > 0 ? (
                  <div className="max-h-44 overflow-y-auto rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3">
                    <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--ats-text-soft)]">
                      Linked employee records to permanently remove
                    </div>
                    <ul className="space-y-1.5 text-xs">
                      {inspection.purgeable_records.map((r) => (
                        <li key={r.key} className="flex items-center justify-between gap-2 text-[var(--ats-text)]">
                          <span>{r.label}</span>
                          <span className="rounded-md border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-2 py-0.5 font-semibold tabular-nums">
                            {r.count}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {inspection.warnings.length > 0 ? (
                  <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3">
                    <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--ats-text-soft)]">
                      Also removed cleanly
                    </div>
                    <ul className="space-y-1 text-xs text-[var(--ats-text-muted)]">
                      {inspection.warnings.map((w) => (
                        <li key={w.key} className="flex items-center justify-between gap-2">
                          <span>{w.label}</span>
                          <span className="font-semibold tabular-nums text-[var(--ats-text)]">{w.count}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {isForceDelete ? (
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900">
                    <input
                      type="checkbox"
                      checked={purgeConfirmed}
                      disabled={deleting}
                      onChange={(e) => setPurgeConfirmed(e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded accent-rose-600"
                    />
                    <span>
                      I understand this will permanently delete <strong>{inspection.target.full_name}</strong> and all
                      listed linked salary, payslip, tax, and HR records.
                    </span>
                  </label>
                ) : null}

                <div>
                  <label htmlFor="confirm-delete-email" className="mb-1.5 block text-xs font-medium text-[var(--ats-text-muted)]">
                    Type <span className="font-semibold text-[var(--ats-text)]">{inspection.target.email}</span> to confirm
                  </label>
                  <input
                    id="confirm-delete-email"
                    type="email"
                    autoComplete="off"
                    autoFocus
                    disabled={deleting}
                    value={confirmEmail}
                    onChange={(e) => setConfirmEmail(e.target.value)}
                    placeholder={inspection.target.email}
                    className="w-full rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3.5 py-2.5 text-sm text-[var(--ats-text)] outline-none transition focus:border-rose-400 focus:ring-2 focus:ring-rose-500/20"
                  />
                </div>
              </div>
            ) : null}

            {submitError ? (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
                {submitError}
              </div>
            ) : null}
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={deleting}
              className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-4 py-2 text-xs font-semibold text-[var(--ats-text)] transition hover:bg-[var(--ats-bg-panel)] disabled:opacity-50"
            >
              Cancel
            </button>
            {inspection && !isCleanDelete && onDeactivateInstead && employee.employment_status === "active" ? (
              <button
                type="button"
                onClick={() => {
                  const target = employee;
                  onClose();
                  onDeactivateInstead(target);
                }}
                className="rounded-xl bg-[var(--ats-primary)] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[var(--ats-primary-hover)]"
              >
                Deactivate instead
              </button>
            ) : null}
            {isCleanDelete || isForceDelete ? (
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                disabled={!canConfirm}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                {deleting
                  ? "Deleting…"
                  : isForceDelete
                    ? "Delete employee & records"
                    : "Delete permanently"}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </ViewportPortal>
  );
}
