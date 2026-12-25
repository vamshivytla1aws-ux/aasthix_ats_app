"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { apiFetchJson } from "@/lib/apiClient";
import { ATS_TIMEZONE_LABEL, kolkataLocalToUtcIso } from "@/lib/timezones";
import { DatePicker, TimePicker } from "@/components/ui/DateTimeFields";
import ViewportPortal from "@/components/ui/ViewportPortal";
import SearchableSelect from "@/components/ui/SearchableSelect";
import {
  appendMeetingDetailsToBody,
  getLocalDateInputs,
  type ApplicationRow,
  type CalendarConnectionStatus,
  type ChecklistItem,
  type InterviewActionState,
} from "@/components/pipeline/types";

export default function ScheduleInterviewModal({
  mode,
  app,
  calendarStatus,
  onClose,
  onOptimisticPatch,
  onSaved,
  onForbidden,
}: {
  mode: "schedule" | "reschedule";
  app: ApplicationRow;
  calendarStatus: CalendarConnectionStatus;
  onClose: () => void;
  onOptimisticPatch?: (applicationId: number, patch: Partial<ApplicationRow>, rollbackRow: ApplicationRow) => void;
  onSaved: (input: {
    updated: ApplicationRow;
    message: string;
    partialWarning?: string | null;
  }) => void;
  onForbidden: (err: unknown) => boolean;
}) {
  const isReschedule = mode === "reschedule";
  const initialLocal = isReschedule ? getLocalDateInputs(app.interview_datetime) : { date: "", time: "" };
  const initialAttendees = Array.isArray(app.interview_attendee_emails)
    ? app.interview_attendee_emails.join(", ")
    : "";

  const [currentApp, setCurrentApp] = useState<ApplicationRow>(app);
  const [date, setDate] = useState(initialLocal.date);
  const [time, setTime] = useState(initialLocal.time);
  const [durationMinutes, setDurationMinutes] = useState<15 | 30 | 45 | 60>(60);
  const [timezone] = useState(ATS_TIMEZONE_LABEL);
  const [meetingMode, setMeetingMode] = useState(
    isReschedule ? (app.meet_link ? "Google Meet" : "Manual") : "Google Meet"
  );
  const [meetingLocation, setMeetingLocation] = useState("");
  const [notes, setNotes] = useState(isReschedule ? app.interview_status_note || "" : "");
  const [attendees, setAttendees] = useState(initialAttendees);

  const [busy, setBusy] = useState(false);
  const [deliveryRetry, setDeliveryRetry] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [actionState, setActionState] = useState<InterviewActionState>("idle");

  const [draftTo, setDraftTo] = useState("");
  const [draftCc, setDraftCc] = useState(initialAttendees);
  const [draftSubject, setDraftSubject] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [draftSource, setDraftSource] = useState<"ai" | "fallback" | null>(null);
  const [sendWhatsApp, setSendWhatsApp] = useState(false);

  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [checklistLoading, setChecklistLoading] = useState(false);
  const [checklistSaving, setChecklistSaving] = useState(false);

  const draftKeyRef = useRef("");
  const draftEditedRef = useRef(false);
  const idempotencyRef = useRef(
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `inv-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  );

  useEffect(() => {
    let cancelled = false;
    setChecklistLoading(true);
    apiFetchJson<{ checklist: ChecklistItem[] }>(`/api/applications/${app.id}/interview-checklist`)
      .then((res) => {
        if (!cancelled) setChecklist(Array.isArray(res?.checklist) ? res.checklist : []);
      })
      .catch(() => {
        if (!cancelled) setChecklist([]);
      })
      .finally(() => {
        if (!cancelled) setChecklistLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [app.id]);

  const generateDraft = useCallback(
    async (force = false) => {
      if (!date || !time) return;
      const key = JSON.stringify({
        appId: currentApp.id,
        isReschedule,
        date,
        time,
        timezone,
        durationMinutes,
        meetingMode,
        meetingLocation,
        attendees,
        notes,
      });
      if (!force && draftEditedRef.current) return;
      if (!force && draftKeyRef.current === key) return;
      draftKeyRef.current = key;
      setDraftBusy(true);
      setDraftError(null);
      try {
        const iso = kolkataLocalToUtcIso(date, time);
        if (!iso) {
          setDraftError("Invalid interview date/time.");
          return;
        }
        const data = await apiFetchJson<{
          subject?: string;
          body?: string;
          defaultTo?: string;
          defaultCc?: string[];
          source?: "ai" | "fallback";
        }>(`/api/applications/${currentApp.id}/draft-interview-invite`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            interviewDatetime: iso,
            timezoneLabel: timezone,
            durationMinutes,
            meetingMode,
            meetingLocation,
            panelEmails: attendees,
            notes,
            meetLink: currentApp.meet_link || null,
            isReschedule,
          }),
        });
        if (typeof data.subject === "string") setDraftSubject(data.subject);
        if (typeof data.body === "string") setDraftBody(data.body);
        if (typeof data.defaultTo === "string") setDraftTo(data.defaultTo);
        if (Array.isArray(data.defaultCc)) setDraftCc(data.defaultCc.join(", "));
        setDraftSource(data.source ?? null);
        if (!force) draftEditedRef.current = false;
      } catch (err: any) {
        setDraftError(err?.message || "Failed to generate interview invite draft.");
      } finally {
        setDraftBusy(false);
      }
    },
    [
      currentApp.id,
      currentApp.meet_link,
      isReschedule,
      date,
      time,
      timezone,
      durationMinutes,
      meetingMode,
      meetingLocation,
      attendees,
      notes,
    ]
  );

  useEffect(() => {
    if (!date || !time) return;
    const timer = window.setTimeout(() => {
      void generateDraft();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [date, time, timezone, durationMinutes, meetingMode, meetingLocation, attendees, notes, generateDraft]);

  async function saveChecklist(appId: number) {
    if (checklist.length === 0) return;
    setChecklistSaving(true);
    try {
      await apiFetchJson(`/api/applications/${appId}/interview-checklist`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ checklist }),
      });
    } finally {
      setChecklistSaving(false);
    }
  }

  async function handleSubmit(sendInvite = false) {
    if (!date || !time) {
      setDialogError("Select a valid interview date and time before continuing.");
      return;
    }
    if (sendInvite && (!draftTo.trim() || !draftSubject.trim() || !draftBody.trim())) {
      setDialogError(
        !draftTo.trim()
          ? "The candidate profile does not have a valid email address. Update the candidate profile before sending."
          : isReschedule
            ? "The updated invitation draft is incomplete. Regenerate it or complete its subject and body."
            : "The invitation draft is incomplete. Regenerate the draft or complete its subject and body."
      );
      return;
    }
    const iso = kolkataLocalToUtcIso(date, time);
    if (!iso) {
      setDialogError("The interview date or time is invalid. Use DD-MM-YYYY and a valid IST time.");
      return;
    }

    setBusy(true);
    setDialogError(null);
    let scheduleSaved = false;
    let inviteStarted = false;
    const rollbackRow = currentApp;

    try {
      let updated = currentApp;
      if (!(sendInvite && deliveryRetry)) {
        setActionState("saving");
        if (!isReschedule && onOptimisticPatch) {
          onOptimisticPatch(
            currentApp.id,
            {
              stage: "Interview",
              interview_scheduled: true,
              interview_datetime: iso,
              updated_at: new Date().toISOString(),
            },
            rollbackRow
          );
        }
        updated = await apiFetchJson<ApplicationRow>("/api/applications", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            isReschedule
              ? {
                  id: currentApp.id,
                  interview_datetime: iso,
                  interview_duration_minutes: durationMinutes,
                  interview_attendee_emails: attendees,
                  interview_status_note: notes,
                  reminder_sent: false,
                  send_email: false,
                  skip_google_sync: true,
                }
              : {
                  id: currentApp.id,
                  stage: "Interview",
                  interview_scheduled: true,
                  interview_datetime: iso,
                  interview_duration_minutes: durationMinutes,
                  interview_attendee_emails: attendees,
                  interview_status_note: notes,
                  send_email: false,
                  skip_google_sync: true,
                }
          ),
        });
        scheduleSaved = true;
        setCurrentApp(updated);
        try {
          await saveChecklist(currentApp.id);
        } catch (checkErr: any) {
          if (!sendInvite) {
            setDialogError(
              checkErr?.message ||
                (isReschedule
                  ? "New time saved, but checklist notes could not be saved."
                  : "Schedule saved, but checklist notes could not be saved.")
            );
            return;
          }
        }
      } else {
        scheduleSaved = true;
      }

      if (sendInvite) {
        inviteStarted = true;
        setActionState("creating_google_event");
        const inviteResult = await apiFetchJson<{
          calendar_sync_status?: string;
          meet_link?: string | null;
          external_calendar_event_id?: string | null;
        }>(`/api/applications/${currentApp.id}/send-interview-invite`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            to: draftTo,
            cc: draftCc,
            subject: draftSubject,
            body: appendMeetingDetailsToBody(draftBody, {
              meetLink: updated.meet_link,
              meetingMode,
              meetingLocation,
            }),
            invite_mode: isReschedule ? "rescheduled" : "scheduled",
            meeting_mode: meetingMode,
            meeting_location: meetingLocation,
            duration_minutes: durationMinutes,
            allow_email_fallback: false,
            idempotency_key: idempotencyRef.current,
            send_whatsapp: sendWhatsApp,
          }),
        });
        if (inviteResult) {
          updated = {
            ...updated,
            meet_link: inviteResult.meet_link ?? updated.meet_link,
            external_calendar_event_id: inviteResult.external_calendar_event_id ?? updated.external_calendar_event_id,
            calendar_sync_status: inviteResult.calendar_sync_status as ApplicationRow["calendar_sync_status"],
          };
        }
        setActionState("sent");
      }

      const partialWarning =
        updated.operation_status === "partial" || updated.partial_error
          ? updated.user_message || "Schedule updated, but some follow-up actions failed."
          : null;

      onSaved({
        updated,
        message: sendInvite
          ? isReschedule
            ? "Interview rescheduled and Google Calendar update sent."
            : "Interview scheduled and Google Calendar invitation sent."
          : isReschedule
            ? "Updated interview schedule saved without sending an invitation."
            : "Interview schedule saved without sending an invitation.",
        partialWarning,
      });
    } catch (err: any) {
      if (!scheduleSaved && !isReschedule && onOptimisticPatch) {
        onOptimisticPatch(currentApp.id, rollbackRow, rollbackRow);
      }
      const message = inviteStarted
        ? isReschedule
          ? `The new time is saved, but Google could not update the invitation. ${err.message || "Test or reconnect Google Calendar, then retry."}`
          : `The schedule is saved, but Google could not send the invitation. ${err.message || "Test or reconnect Google Calendar, then retry."}`
        : scheduleSaved
          ? `The ${isReschedule ? "new time" : "schedule"} is saved, but a follow-up step failed. ${err.message || ""}`.trim()
          : err.message || (isReschedule ? "The interview could not be rescheduled." : "The interview schedule could not be saved.");
      if (!onForbidden(err)) setDialogError(message);
      setActionState("failed");
      if (inviteStarted) setDeliveryRetry(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ViewportPortal onClose={onClose} busy={busy} dirty={Boolean(date || time || draftBody)}>
      <div
        className="fixed inset-0 z-[var(--ats-layer-dialog)]"
        role="dialog"
        aria-modal="true"
        aria-label={isReschedule ? "Reschedule interview" : "Schedule interview"}
      >
        <div data-viewport-close className="absolute inset-0 bg-black/30" />
        <div className="absolute inset-0 flex items-center justify-center p-0 sm:p-4">
          <div className="h-full w-full max-w-3xl overflow-y-auto bg-white p-4 shadow-md sm:h-auto sm:max-h-[92vh] sm:rounded-2xl sm:border sm:border-slate-200 sm:p-6">
            <div className="sticky -top-4 z-10 -mx-4 flex items-start justify-between gap-6 border-b border-slate-100 bg-white px-4 pb-4 pt-1 sm:-top-6 sm:-mx-6 sm:px-6">
              <div>
                <div className="text-lg font-semibold">
                  {isReschedule ? "Reschedule Interview" : "Schedule Interview"}
                </div>
                <div className="text-sm text-slate-600">
                  {currentApp.candidate_full_name} — {currentApp.job_title}
                </div>
              </div>
              <button
                data-viewport-close
                type="button"
                onClick={onClose}
                className="rounded-xl border border-gray-300 px-3 py-2 text-sm hover:bg-gray-50 transition-all duration-200"
                disabled={busy}
              >
                Close
              </button>
            </div>

            {dialogError ? (
              <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">
                <div className="font-semibold">
                  {isReschedule ? "Updated invitation needs attention" : "Interview invitation needs attention"}
                </div>
                <div className="mt-1">{dialogError}</div>
                {!draftTo.trim() ? (
                  <Link href={`/candidates/${currentApp.candidate_id}`} className="mt-2 inline-flex font-semibold text-rose-900 underline">
                    Open candidate profile
                  </Link>
                ) : null}
              </div>
            ) : null}
            {draftBusy || actionState !== "idle" ? (
              <div className="mt-4 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-800" aria-live="polite">
                {draftBusy
                  ? isReschedule
                    ? "Generating the updated invitation draft..."
                    : "Generating the recruiter invitation draft..."
                  : actionState === "saving"
                    ? isReschedule
                      ? "Saving the new interview time..."
                      : "Saving the interview schedule..."
                    : actionState === "creating_google_event"
                      ? isReschedule
                        ? "Updating the Google Calendar event and invitation..."
                        : "Creating the Google Calendar event and Meet invitation..."
                      : actionState === "sent"
                        ? isReschedule
                          ? "Google invitation updated."
                          : "Google invitation sent."
                        : "Invitation delivery failed. The saved schedule is ready for retry."}
              </div>
            ) : null}

            <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block mb-1 text-sm text-gray-600">Date</label>
                <DatePicker
                  value={date}
                  onChange={setDate}
                  disabled={busy}
                  aria-label={isReschedule ? "Reschedule date" : "Interview date"}
                />
              </div>
              <div>
                <label className="block mb-1 text-sm text-gray-600">Time</label>
                <TimePicker value={time} onChange={setTime} disabled={busy} />
              </div>
              <div>
                <SearchableSelect
                  className="w-full mt-2"
                  value={String(durationMinutes)}
                  onChange={(val) => setDurationMinutes(Number(val) as 15 | 30 | 45 | 60)}
                  options={[
                    { value: "15", label: "15 minutes" },
                    { value: "30", label: "30 minutes" },
                    { value: "45", label: "45 minutes" },
                    { value: "60", label: "1 hour" },
                  ]}
                />
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block mb-1 text-sm text-gray-600">Display timezone</label>
                <input
                  type="text"
                  className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={timezone}
                  disabled
                  placeholder={ATS_TIMEZONE_LABEL}
                />
              </div>
              <div>
                <SearchableSelect
                  className="w-full mt-2"
                  value={meetingMode}
                  onChange={setMeetingMode}
                  options={[
                    { value: "Google Meet", label: "Google Meet" },
                    { value: "Phone", label: "Phone" },
                    { value: "On-site", label: "On-site" },
                    { value: "Virtual", label: "Virtual" },
                  ]}
                />
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block mb-1 text-sm text-gray-600">Location / access details</label>
                <input
                  type="text"
                  className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={meetingLocation}
                  onChange={(e) => setMeetingLocation(e.target.value)}
                  disabled={busy}
                  placeholder="Office address, dial-in note, lobby instructions..."
                />
              </div>
              <div>
                <label className="block mb-1 text-sm text-gray-600">Recruiter notes</label>
                <input
                  type="text"
                  className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  disabled={busy}
                  placeholder="Optional note for the invite"
                />
              </div>
            </div>

            <div className="mt-4">
              <label className="block mb-1 text-sm text-gray-600">Internal panel emails</label>
              <textarea
                className="min-h-[88px] w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                value={attendees}
                onChange={(e) => setAttendees(e.target.value)}
                placeholder="panel1@aasthix.com, panel2@aasthix.com"
                disabled={busy}
              />
              <p className="mt-1 text-xs text-slate-500">
                {calendarStatus?.shared_google?.connected
                  ? isReschedule
                    ? "The shared Google Calendar will update the Meet invite for the candidate and these attendees."
                    : `Google Meet invite will be created from ${calendarStatus.shared_google.account_email || "the shared Google account"} and sent to the candidate plus these attendees.`
                  : "Google Calendar is not connected. You can save the schedule, but sending requires connecting the shared Google account in Settings."}
              </p>
            </div>

            {!isReschedule ? (
              <div className="mt-4 rounded-xl border border-slate-200 p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Interview Questions Checklist
                </div>
                {checklistLoading ? <div className="mt-2 text-xs text-slate-500">Loading checklist...</div> : null}
                <div className="mt-2 max-h-44 space-y-2 overflow-y-auto pr-1">
                  {checklist.map((item, idx) => (
                    <div key={item.question_id} className="rounded-lg border border-slate-200 p-2">
                      <label className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={Boolean(item.asked)}
                          onChange={(e) =>
                            setChecklist((prev) => prev.map((x, i) => (i === idx ? { ...x, asked: e.target.checked } : x)))
                          }
                        />
                        <span className="text-xs font-medium text-slate-800">
                          [{item.category}] {item.question}
                        </span>
                      </label>
                      <textarea
                        className="mt-2 w-full rounded-lg border border-slate-200 px-2 py-1 text-xs"
                        placeholder="Notes..."
                        value={item.notes || ""}
                        onChange={(e) =>
                          setChecklist((prev) => prev.map((x, i) => (i === idx ? { ...x, notes: e.target.value } : x)))
                        }
                      />
                      <div className="mt-2 flex items-center gap-2 text-xs text-slate-600">
                        <SearchableSelect
                          className="mt-1 min-w-[120px]"
                          value={item.rating != null ? String(item.rating) : ""}
                          onChange={(val) => {
                            setChecklist((prev) =>
                              prev.map((x, i) =>
                                i === idx ? { ...x, rating: val === "" ? null : Number(val) } : x
                              )
                            );
                          }}
                          placeholder="—"
                          options={[
                            { value: "", label: "—" },
                            ...[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) })),
                          ]}
                        />
                      </div>
                    </div>
                  ))}
                  {!checklistLoading && checklist.length === 0 ? (
                    <div className="text-xs text-slate-500">No job questions configured.</div>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="mt-4 rounded-xl border border-slate-200 p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-slate-900">Interview invite email</div>
                  <div className="text-xs text-slate-500">
                    Auto-generated from the JD and your calendar details. You can edit before sending.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    draftEditedRef.current = false;
                    void generateDraft(true);
                  }}
                  disabled={draftBusy || busy || !date || !time}
                  className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {draftBusy ? "Generating..." : "Regenerate draft"}
                </button>
              </div>
              {draftError ? (
                <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                  {draftError}
                </div>
              ) : null}
              <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block mb-1 text-sm text-gray-600">To</label>
                  <input
                    type="text"
                    className="w-full rounded-xl border border-gray-300 bg-slate-50 px-3 py-2 text-sm text-slate-700"
                    value={draftTo}
                    readOnly
                    aria-readonly="true"
                  />
                  <p className="mt-1 text-xs text-slate-500">Locked to the candidate profile email.</p>
                </div>
                <div>
                  <label className="block mb-1 text-sm text-gray-600">CC panel members</label>
                  <input
                    type="text"
                    className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={draftCc}
                    onChange={(e) => setDraftCc(e.target.value)}
                    disabled={busy}
                  />
                </div>
              </div>
              <div className="mt-3">
                <label className="block mb-1 text-sm text-gray-600">Subject</label>
                <input
                  type="text"
                  className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={draftSubject}
                  onChange={(e) => {
                    draftEditedRef.current = true;
                    setDraftSubject(e.target.value);
                  }}
                  disabled={busy}
                />
              </div>
              <div className="mt-3">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="block text-sm text-gray-600">Body</label>
                  <span className="text-[11px] font-semibold text-slate-500">
                    {draftSource === "ai"
                      ? "Draft generated from JD"
                      : draftSource === "fallback"
                        ? "Fallback template used"
                        : "Waiting for details"}
                  </span>
                </div>
                <textarea
                  className="min-h-[220px] w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={draftBody}
                  onChange={(e) => {
                    draftEditedRef.current = true;
                    setDraftBody(e.target.value);
                  }}
                  disabled={busy}
                />
              </div>
            </div>

            <label className="mt-4 flex cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3.5 py-2.5 text-xs text-[var(--ats-text-muted)]">
              <input
                type="checkbox"
                checked={sendWhatsApp}
                disabled={busy}
                onChange={(e) => setSendWhatsApp(e.target.checked)}
                className="h-4 w-4 rounded accent-[#0f766e]"
              />
              <span>
                Also send interview details on <strong>WhatsApp</strong> (only sends if candidate opted in &amp; WhatsApp is enabled)
              </span>
            </label>

            <div className="sticky -bottom-4 z-10 -mx-4 mt-4 flex flex-wrap justify-end gap-2 border-t border-slate-100 bg-white px-4 pb-1 pt-4 sm:-bottom-6 sm:-mx-6 sm:px-6 sm:pb-2">
              <button
                type="button"
                onClick={() => void handleSubmit(false)}
                disabled={busy || checklistSaving}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {busy || checklistSaving
                  ? isReschedule
                    ? "Rescheduling..."
                    : "Scheduling..."
                  : isReschedule
                    ? "Save schedule only"
                    : "Create schedule only"}
              </button>
              <button
                type="button"
                onClick={() => void handleSubmit(true)}
                disabled={busy || checklistSaving}
                className="rounded-xl bg-blue-600 text-white px-4 py-2 text-sm font-semibold hover:bg-blue-700 transition-all duration-200 disabled:opacity-50"
              >
                {busy || checklistSaving
                  ? "Sending..."
                  : deliveryRetry
                    ? isReschedule
                      ? "Retry updated invitation"
                      : "Retry invitation"
                    : isReschedule
                      ? "Save + send updated invite"
                      : "Create schedule + send invite"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </ViewportPortal>
  );
}
