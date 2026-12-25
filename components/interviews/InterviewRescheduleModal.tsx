"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import ViewportPortal from "@/components/ui/ViewportPortal";
import { DatePicker, TimePicker } from "@/components/ui/DateTimeFields";
import { apiFetchJson } from "@/lib/apiClient";
import { ATS_TIMEZONE_LABEL, kolkataLocalToUtcIso } from "@/lib/timezones";
import {
  appendMeetingDetailsToBody,
  getLocalDateTimeInputs,
  type ApplicationRow,
  type CalendarStatusResponse,
  type InterviewActionState,
} from "@/components/interviews/interviewTypes";

export default function InterviewRescheduleModal({
  interview,
  calendarStatus,
  onClose,
  onSaved,
  onPermissionError,
}: {
  interview: ApplicationRow;
  calendarStatus: CalendarStatusResponse | null;
  onClose: () => void;
  onSaved: (updated: ApplicationRow, message: string) => void;
  onPermissionError: (err: unknown) => void;
}) {
  const initialInputs = getLocalDateTimeInputs(interview.interview_datetime);
  const initialDuration = ([15, 30, 45, 60].includes(Number(interview.interview_duration_minutes))
    ? Number(interview.interview_duration_minutes)
    : 60) as 15 | 30 | 45 | 60;
  const initialAttendees = Array.isArray(interview.interview_attendee_emails)
    ? interview.interview_attendee_emails.join(", ")
    : "";
  const initialNotes = interview.interview_status_note || "";
  const initialReason = interview.interview_reschedule_reason || "";

  const [date, setDate] = useState(initialInputs.date);
  const [time, setTime] = useState(initialInputs.time);
  const [durationMinutes, setDurationMinutes] = useState<15 | 30 | 45 | 60>(initialDuration);
  const [meetingMode, setMeetingMode] = useState("Google Meet");
  const [meetingLocation, setMeetingLocation] = useState("");
  const [reason, setReason] = useState(initialReason);
  const [attendees, setAttendees] = useState(initialAttendees);
  const [notes, setNotes] = useState(initialNotes);

  const [draftTo, setDraftTo] = useState("");
  const [draftCc, setDraftCc] = useState(initialAttendees);
  const [draftSubject, setDraftSubject] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [draftSource, setDraftSource] = useState<"ai" | "fallback" | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);

  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [actionState, setActionState] = useState<InterviewActionState>("idle");
  const [deliveryRetry, setDeliveryRetry] = useState(false);

  const idempotencyRef = useRef(crypto.randomUUID());
  const submitLockRef = useRef(false);
  const draftAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      draftAbortRef.current?.abort();
    };
  }, []);

  const scheduleDirty =
    date !== initialInputs.date ||
    time !== initialInputs.time ||
    durationMinutes !== initialDuration ||
    reason !== initialReason ||
    attendees !== initialAttendees ||
    notes !== initialNotes ||
    meetingLocation !== "";

  function resetRetryIfScheduleEdited() {
    if (deliveryRetry) {
      setDeliveryRetry(false);
      idempotencyRef.current = crypto.randomUUID();
    }
  }

  async function generateDraft() {
    if (!date || !time) {
      setDraftError("Select a valid date and time before generating a draft.");
      return;
    }
    draftAbortRef.current?.abort();
    const controller = new AbortController();
    draftAbortRef.current = controller;
    setDraftBusy(true);
    setDraftError(null);
    try {
      const iso = kolkataLocalToUtcIso(date, time);
      if (!iso) {
        setDraftError("Invalid date/time.");
        return;
      }
      const data = await apiFetchJson<{
        subject?: string;
        body?: string;
        defaultTo?: string;
        defaultCc?: string[];
        source?: "ai" | "fallback";
      }>(`/api/applications/${interview.id}/draft-interview-invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          interviewDatetime: iso,
          timezoneLabel: ATS_TIMEZONE_LABEL,
          durationMinutes,
          meetingMode,
          meetingLocation,
          panelEmails: attendees,
          notes,
          meetLink: interview.meet_link || null,
          isReschedule: true,
        }),
      });
      if (controller.signal.aborted) return;
      if (typeof data.defaultTo === "string") setDraftTo(data.defaultTo);
      if (Array.isArray(data.defaultCc)) setDraftCc(data.defaultCc.join(", "));
      if (typeof data.subject === "string") setDraftSubject(data.subject);
      if (typeof data.body === "string") setDraftBody(data.body);
      setDraftSource(data.source ?? null);
      setDraftDirty(false);
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === "AbortError" || controller.signal.aborted) return;
      setDraftError(err instanceof Error ? err.message : "Failed to generate interview invite draft.");
    } finally {
      if (!controller.signal.aborted) setDraftBusy(false);
    }
  }

  async function submitReschedule(sendInvite: boolean) {
    if (submitLockRef.current || busy) return;
    if (!date || !time) {
      setDialogError("Select a valid interview date and time before continuing.");
      return;
    }
    if (sendInvite && (!draftTo.trim() || !draftSubject.trim() || !draftBody.trim())) {
      setDialogError(
        !draftTo.trim()
          ? "Click Generate AI draft to load the candidate email and draft before sending."
          : "The updated invitation draft is incomplete. Generate it or fill in the subject and body.",
      );
      return;
    }

    submitLockRef.current = true;
    setBusy(true);
    setDialogError(null);
    let scheduleSaved = false;
    try {
      const iso = kolkataLocalToUtcIso(date, time);
      if (!iso) {
        setDialogError("The interview date or time is invalid. Use a valid IST date and time.");
        return;
      }

      let updated = interview;
      if (!(sendInvite && deliveryRetry)) {
        setActionState("saving");
        updated = await apiFetchJson<ApplicationRow>("/api/applications", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: interview.id,
            stage: "Interview",
            interview_scheduled: true,
            interview_datetime: iso,
            interview_duration_minutes: durationMinutes,
            interview_reschedule_reason: reason.trim() || null,
            interview_cancel_reason: "",
            interview_no_show: false,
            send_email: false,
            interview_attendee_emails: attendees,
            interview_status_note: notes,
            skip_google_sync: true,
          }),
        });
        scheduleSaved = true;
      } else {
        scheduleSaved = true;
      }

      if (sendInvite) {
        setActionState("creating_google_event");
        const inviteResult = await apiFetchJson<{
          calendar_sync_status?: string;
          meet_link?: string | null;
          external_calendar_event_id?: string | null;
        }>(`/api/applications/${interview.id}/send-interview-invite`, {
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
            invite_mode: "rescheduled",
            meeting_mode: meetingMode,
            meeting_location: meetingLocation,
            duration_minutes: durationMinutes,
            allow_email_fallback: false,
            idempotency_key: idempotencyRef.current,
          }),
        });
        updated = {
          ...updated,
          meet_link: inviteResult.meet_link ?? updated.meet_link,
          external_calendar_event_id: inviteResult.external_calendar_event_id ?? updated.external_calendar_event_id,
          calendar_sync_status: inviteResult.calendar_sync_status as ApplicationRow["calendar_sync_status"],
        };
        setActionState("sent");
      }

      onSaved(
        updated,
        sendInvite
          ? "Interview rescheduled and Google Calendar update sent."
          : "Updated interview schedule saved without sending an invitation.",
      );
    } catch (err: unknown) {
      onPermissionError(err);
      const msg = err instanceof Error ? err.message : "The interview could not be rescheduled.";
      setDialogError(
        scheduleSaved
          ? `The new time is saved, but Google could not update the invitation. ${msg}`
          : msg,
      );
      setActionState("failed");
      if (scheduleSaved && sendInvite) setDeliveryRetry(true);
    } finally {
      setBusy(false);
      submitLockRef.current = false;
    }
  }

  return (
    <ViewportPortal onClose={onClose} busy={busy} dirty={scheduleDirty || draftDirty}>
      <div className="fixed inset-0 z-[var(--ats-layer-dialog)]" role="dialog" aria-modal="true" aria-label="Reschedule interview">
        <div data-viewport-close className="absolute inset-0 bg-black/30" />
        <div className="absolute inset-0 flex items-center justify-center p-0 sm:p-4">
          <div className="h-full w-full max-w-3xl overflow-y-auto bg-white p-4 shadow-md sm:h-auto sm:max-h-[92vh] sm:rounded-2xl sm:border sm:border-[#e2e8f0] sm:p-6">
            <div className="sticky -top-4 z-10 -mx-4 flex items-start justify-between gap-6 border-b border-[#e2e8f0] bg-white px-4 pb-4 pt-1 sm:-top-6 sm:-mx-6 sm:px-6">
              <div>
                <h2 className="text-lg font-semibold text-[#0d3b38]">Reschedule Interview</h2>
                <div className="mt-1 text-sm text-slate-600">
                  {interview.candidate_full_name} — {interview.job_title}
                </div>
              </div>
              <button
                data-viewport-close
                type="button"
                onClick={onClose}
                className="rounded-xl border border-[#e2e8f0] px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-[#f5f7f6]"
              >
                Close
              </button>
            </div>

            {dialogError ? (
              <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">
                <div className="font-semibold">Interview invitation needs attention</div>
                <div className="mt-1">{dialogError}</div>
                {!draftTo.trim() && interview.candidate_id ? (
                  <Link
                    href={`/candidates/${interview.candidate_id}?application=${interview.id}`}
                    className="mt-2 inline-flex font-semibold text-rose-900 underline underline-offset-2"
                  >
                    Open candidate profile
                  </Link>
                ) : null}
              </div>
            ) : null}

            {draftBusy || actionState === "saving" || actionState === "creating_google_event" ? (
              <div className="mt-4 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-[#0d3b38]" role="status" aria-live="polite">
                {draftBusy
                  ? "Generating the updated invitation draft…"
                  : actionState === "saving"
                    ? "Saving the updated interview schedule…"
                    : "Updating the Google Calendar event and sending the invitation…"}
              </div>
            ) : null}

            <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Date</label>
                <DatePicker
                  value={date}
                  onChange={(v) => {
                    setDate(v);
                    resetRetryIfScheduleEdited();
                  }}
                  disabled={busy}
                  aria-label="Reschedule date"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Time ({ATS_TIMEZONE_LABEL})</label>
                <TimePicker
                  value={time}
                  onChange={(v) => {
                    setTime(v);
                    resetRetryIfScheduleEdited();
                  }}
                  disabled={busy}
                />
              </div>
              <div>
                <label htmlFor="reschedule-duration" className="mb-1 block text-xs font-medium text-slate-600">Duration</label>
                <select
                  id="reschedule-duration"
                  className="w-full rounded-xl border border-[#e2e8f0] px-3 py-2 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e] disabled:opacity-50"
                  value={String(durationMinutes)}
                  onChange={(e) => {
                    setDurationMinutes(Number(e.target.value) as 15 | 30 | 45 | 60);
                    resetRetryIfScheduleEdited();
                  }}
                  disabled={busy}
                >
                  <option value="15">15 minutes</option>
                  <option value="30">30 minutes</option>
                  <option value="45">45 minutes</option>
                  <option value="60">1 hour</option>
                </select>
              </div>
              <div>
                <label htmlFor="reschedule-mode" className="mb-1 block text-xs font-medium text-slate-600">Interview mode</label>
                <select
                  id="reschedule-mode"
                  className="w-full rounded-xl border border-[#e2e8f0] px-3 py-2 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e] disabled:opacity-50"
                  value={meetingMode}
                  onChange={(e) => {
                    setMeetingMode(e.target.value);
                    resetRetryIfScheduleEdited();
                  }}
                  disabled={busy}
                >
                  <option value="Google Meet">Google Meet</option>
                  <option value="Phone">Phone</option>
                  <option value="On-site">On-site</option>
                  <option value="Virtual">Virtual</option>
                </select>
              </div>
            </div>

            <div className="mt-4">
              <label htmlFor="reschedule-reason" className="mb-1 block text-xs font-medium text-slate-600">Reschedule reason</label>
              <input
                id="reschedule-reason"
                type="text"
                className="w-full rounded-xl border border-[#e2e8f0] px-3 py-2 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e] disabled:opacity-50"
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  resetRetryIfScheduleEdited();
                }}
                disabled={busy}
                placeholder="Panel unavailable / candidate request / conflict..."
              />
            </div>

            <div className="mt-4">
              <label htmlFor="reschedule-attendees" className="mb-1 block text-xs font-medium text-slate-600">Internal panel emails</label>
              <textarea
                id="reschedule-attendees"
                className="min-h-[76px] w-full rounded-xl border border-[#e2e8f0] px-3 py-2 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e] disabled:opacity-50"
                value={attendees}
                onChange={(e) => {
                  setAttendees(e.target.value);
                  resetRetryIfScheduleEdited();
                }}
                disabled={busy}
                placeholder="panel1@aasthix.com, panel2@aasthix.com"
              />
              <p className="mt-1 text-xs text-slate-500">
                {calendarStatus?.shared_google?.connected
                  ? `Google Meet invite will be updated from ${calendarStatus.shared_google.account_email || "the shared calendar account"}.`
                  : "Google Calendar is not connected. You can save the new time, but sending requires reconnecting Google Calendar in Settings."}
              </p>
            </div>

            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div>
                <label htmlFor="reschedule-location" className="mb-1 block text-xs font-medium text-slate-600">Location / access details</label>
                <input
                  id="reschedule-location"
                  type="text"
                  className="w-full rounded-xl border border-[#e2e8f0] px-3 py-2 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e] disabled:opacity-50"
                  value={meetingLocation}
                  onChange={(e) => {
                    setMeetingLocation(e.target.value);
                    resetRetryIfScheduleEdited();
                  }}
                  disabled={busy}
                  placeholder="Office address, dial-in note..."
                />
              </div>
              <div>
                <label htmlFor="reschedule-notes" className="mb-1 block text-xs font-medium text-slate-600">Recruiter notes</label>
                <input
                  id="reschedule-notes"
                  type="text"
                  className="w-full rounded-xl border border-[#e2e8f0] px-3 py-2 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e] disabled:opacity-50"
                  value={notes}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    resetRetryIfScheduleEdited();
                  }}
                  disabled={busy}
                  placeholder="Optional note for the invite"
                />
              </div>
            </div>

            <div className="mt-5 rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-[#0d3b38]">Interview invite email</div>
                  <div className="text-xs text-slate-500">
                    Click Generate AI draft to prepare an invite email. Personal details are redacted before AI drafting.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void generateDraft()}
                  disabled={draftBusy || busy || !date || !time}
                  className="rounded-xl border border-[#0f766e] bg-white px-3.5 py-2 text-xs font-semibold text-[#0f766e] transition hover:bg-teal-50 disabled:opacity-50"
                >
                  {draftBusy ? "Generating…" : draftBody ? "Regenerate AI draft" : "Generate AI draft"}
                </button>
              </div>
              {draftError ? (
                <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert">
                  {draftError}
                </div>
              ) : null}
              <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label htmlFor="reschedule-draft-to" className="mb-1 block text-xs font-medium text-slate-600">To</label>
                  <input
                    id="reschedule-draft-to"
                    type="text"
                    className="w-full rounded-xl border border-[#e2e8f0] bg-slate-100 px-3 py-2 text-sm text-slate-700"
                    value={draftTo}
                    readOnly
                    aria-readonly="true"
                    placeholder="Loaded when generating draft"
                  />
                </div>
                <div>
                  <label htmlFor="reschedule-draft-cc" className="mb-1 block text-xs font-medium text-slate-600">CC panel members</label>
                  <input
                    id="reschedule-draft-cc"
                    type="text"
                    className="w-full rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
                    value={draftCc}
                    onChange={(e) => {
                      setDraftDirty(true);
                      setDraftCc(e.target.value);
                    }}
                    disabled={busy}
                  />
                </div>
              </div>
              <div className="mt-3">
                <label htmlFor="reschedule-draft-subject" className="mb-1 block text-xs font-medium text-slate-600">Subject</label>
                <input
                  id="reschedule-draft-subject"
                  type="text"
                  className="w-full rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
                  value={draftSubject}
                  onChange={(e) => {
                    setDraftDirty(true);
                    setDraftSubject(e.target.value);
                  }}
                  disabled={busy}
                />
              </div>
              <div className="mt-3">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label htmlFor="reschedule-draft-body" className="block text-xs font-medium text-slate-600">Body</label>
                  <span className="text-[11px] font-semibold text-slate-500">
                    {draftSource === "ai" ? "AI draft (PII redacted)" : draftSource === "fallback" ? "Fallback template used" : "Draft not generated yet"}
                  </span>
                </div>
                <textarea
                  id="reschedule-draft-body"
                  className="min-h-[200px] w-full rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
                  value={draftBody}
                  onChange={(e) => {
                    setDraftDirty(true);
                    setDraftBody(e.target.value);
                  }}
                  disabled={busy}
                />
              </div>
            </div>

            <div className="sticky -bottom-4 z-10 -mx-4 mt-6 flex flex-wrap justify-end gap-2 border-t border-[#e2e8f0] bg-white px-4 pb-1 pt-4 sm:-bottom-6 sm:-mx-6 sm:px-6 sm:pb-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void submitReschedule(false)}
                className="rounded-xl border border-[#e2e8f0] px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-[#f5f7f6] disabled:opacity-50"
              >
                {busy ? "Saving…" : "Save schedule only"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void submitReschedule(true)}
                className="rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#0d5f59] disabled:opacity-50"
              >
                {busy ? "Sending…" : deliveryRetry ? "Retry updated invitation" : "Save + send updated invite"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </ViewportPortal>
  );
}
