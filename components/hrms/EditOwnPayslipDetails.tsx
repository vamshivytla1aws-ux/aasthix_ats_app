"use client";

import { useState, type FormEvent } from "react";
import { apiFetchJson } from "@/lib/apiClient";
import { PAYSLIP_DETAIL_FIELDS, type MaskedPayslipDetails } from "@/lib/hrms/payslipDetails";
import { UI } from "@/lib/ui";

export default function EditOwnPayslipDetails({ phone, saved, onSaved }: {
  phone: string;
  saved?: MaskedPayslipDetails;
  onSaved: () => Promise<unknown>;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const payload: Record<string, string> = {};
    const enteredPhone = String(fields.get("phone") || "").trim();
    if (enteredPhone !== phone) payload.phone = enteredPhone;
    for (const field of PAYSLIP_DETAIL_FIELDS) {
      const value = String(fields.get(field.key) || "").trim();
      if (value) payload[field.key] = value;
    }
    if (!Object.keys(payload).length) {
      setNotice("No changes to save.");
      setEditing(false);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await apiFetchJson("/api/hrms/profile/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      setEditing(false);
      setNotice("Your details were saved for new payslips.");
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save your details.");
    } finally {
      setBusy(false);
    }
  }

  return <section className={UI.card + " p-4 sm:p-5"} aria-label="My payslip details">
    <h2 className="font-semibold">My payslip details</h2>
    <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {PAYSLIP_DETAIL_FIELDS.map(field => <div key={field.key}>
        <dt className="text-sm text-[var(--ats-text-muted)]">{field.label}</dt>
        <dd className="font-medium">{saved?.[field.key] || "Not added"}</dd>
      </div>)}
    </dl>
    {editing ? <form className="mt-4 space-y-3" method="post" onSubmit={save} autoComplete="off">
      <p className="text-sm">Enter only the identifiers you want to add or replace.</p>
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <label className={UI.label}>Phone<input className={UI.input} name="phone" type="tel" defaultValue={phone} maxLength={25} /></label>
        {PAYSLIP_DETAIL_FIELDS.map(field => <label className={UI.label} key={field.key}>{field.label}
          <input className={UI.input} name={field.key} inputMode={field.key === "bankAccountNumber" || field.key === "uanNumber" ? "numeric" : "text"} maxLength={40} autoComplete="off" />
        </label>)}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={UI.primaryButton} disabled={busy}>{busy ? "Saving…" : "Save my details"}</button>
        <button type="button" className={UI.secondaryButton} disabled={busy} onClick={() => { setEditing(false); setError(""); }}>Cancel</button>
      </div>
    </form> : <button type="button" className={UI.secondaryButton + " mt-4"} onClick={() => { setNotice(""); setEditing(true); }}>Edit my details</button>}
    {error && <p className="mt-3 text-sm text-rose-700" role="alert">{error}</p>}
    {notice && <p className="mt-3 text-sm" role="status">{notice}</p>}
  </section>;
}
