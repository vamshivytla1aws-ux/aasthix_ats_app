"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import useSWR from "swr";
import type { Source, SourceInput } from "@/lib/recruitmentIntelligence/sheet";
import { endpoint, errorMessage, load, post } from "./ReportViews";
import { DatePicker } from "@/components/ui/DateTimeFields";

type Id = string | number;
type Audience = "management" | "recruiting" | "hourly";
type Target = { audience: Audience; conversation_id: Id; enabled: boolean };
type Slot = { slot_key: string; local_time: string; enabled: boolean };
type RuntimeHealth = {
  botEnabled: boolean;
  deliveryEnabled: boolean;
  chatAiEnabled: boolean;
  hasOpenAiKey: boolean;
  hasRedis: boolean;
  inlineFallback: boolean;
  googleConfigured: boolean;
  googleWriteEnabled: boolean;
  model: string;
  queuedMentions: number;
  stuckMentions: number;
  failedMentions24h: number;
};
type DailyActivityPayload = {
  from: string;
  to: string;
  rows: Array<{
    user_id: number; recruiter: string; email: string;
    candidates_added: number; submissions: number; stage_moves: number;
    screening_sent: number; interviews_scheduled: number; interviews_completed: number;
    selected: number; emails_sent: number;
  }>;
  totals: Record<string, number>;
  feedbackDropdowns: string[];
  googleWriteEnabled: boolean;
};
type HourlyScheduleConfig = {
  enabled: boolean;
  start_hour: number;
  end_hour: number;
  weekdays_only: boolean;
  skip_if_no_change: boolean;
  send_to_recruiting: boolean;
  include_ats_delta: boolean;
  excluded_dates: string[];
};
type Admin = {
  source: Source | null;
  deliverySwitch: boolean;
  serviceAccountEmail?: string | null;
  runtime?: RuntimeHealth;
  hourlySchedule?: HourlyScheduleConfig;
  nextHourlyRun?: string;
  sync: { id: Id; started_at: string; ok: boolean | null; error: string | null; counts: Record<string, number> }[];
  issues: { issue_key: string; issue_type: string; source_no: string | null; row_hint: number | null; acknowledged_at: string | null }[];
  targets: Target[];
  schedule: Slot[];
  groups: { id: Id; name: string | null }[];
  recruiters: { id: Id; full_name: string; email: string }[];
  reviews: { id: Id; source_no: string; candidate: string; client: string; feedback: string; status_origin: string; suggested_status?: string }[];
  deliveries: { delivery_key: string; audience: Audience; delivered_at: string }[];
  trail: { id: Id; action: string; actor_id: Id | null; created_at: string }[];
};

const field = "w-full rounded-lg border border-current/25 bg-transparent px-3 py-2 text-sm";
const button = "rounded-lg border border-current/25 px-3 py-2 text-sm font-medium disabled:opacity-50";
const section = "rounded-xl border border-current/15 p-4";
const columns = [
  ["source_no", "S.No"], ["date", "Submission date"], ["recruiter", "Recruiter"], ["client", "Client"],
  ["role", "Role"], ["location", "Location"], ["candidate", "Candidate"], ["email", "Email"], ["contact", "Contact"],
  ["current_ctc", "Current CTC"], ["expected_ctc", "Expected CTC"], ["notice_period", "Notice period"], ["feedback", "Feedback"],
];
const reviewStatuses = ["SUBMITTED", "PENDING_FEEDBACK", "SCREENING", "SCREENING_REJECTED", "INTERVIEW_SCHEDULED",
  "INTERVIEW_COMPLETED", "L1_CLEARED", "L1_REJECTED", "L2_SCHEDULED", "L2_CLEARED", "L2_REJECTED", "HR_ROUND",
  "ON_HOLD", "SELECTED", "OFFER_PENDING", "OFFER_RELEASED", "OFFER_ACCEPTED", "OFFER_DECLINED", "JOINING_PENDING",
  "JOINED", "NO_SHOW", "WITHDRAWN", "REJECTED", "UNKNOWN"];
type Preview = {
  headers: string[]; mapping: Record<string, string>; validRows: number; recruiters: string[];
  issues: { type: string; sourceNo: string | null; row: number | null }[];
  preview: { sourceNo: string; date: string; recruiter: string; client: string; role: string; status: string }[];
};

const localDate = (date: string) => new Date(date).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST";
function Field({ name, children }: { name: string; children: ReactNode }) {
  return <label className="block space-y-1 text-sm"><span>{name}</span>{children}</label>;
}

function SourceSettings({ source, users, refresh }: { source: Source | null; users: Admin["recruiters"]; refresh: () => void }) {
  const [spreadsheet, setSpreadsheet] = useState(source?.spreadsheet_id ?? "");
  const [worksheet, setWorksheet] = useState(source?.worksheet ?? "");
  const [header, setHeader] = useState(source?.header_row ?? 1);
  const [interval, setInterval] = useState(source?.interval_minutes ?? 5);
  const [enabled, setEnabled] = useState(source?.sync_enabled ?? false);
  const [mapping, setMapping] = useState<Record<string, string>>(source?.column_mapping ?? {});
  const [recruiters, setRecruiters] = useState<Record<string, number>>(source?.recruiter_mapping ?? {});
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  async function run(action: string) {
    setBusy(action); setNotice(""); setError("");
    const newSource: SourceInput = {
      spreadsheet, worksheet, header_row: header, interval_minutes: interval, sync_enabled: enabled,
      column_mapping: Object.fromEntries(Object.entries(mapping).filter(([, value]) => value.trim())),
      recruiter_mapping: Object.fromEntries(Object.entries(recruiters).filter(([, value]) => value > 0)),
    };
    try {
      if (action === "preview") {
        setPreview(await post<Preview>({ action, source: newSource }));
      } else if (action === "sync") {
        const response = await post<{ counts?: Record<string, number>; skipped?: string }>({ action });
        setNotice(response.skipped || `Sync finished. ${response.counts?.inserted ?? 0} new, ${response.counts?.updated ?? 0} updated, ${response.counts?.issues ?? 0} issues.`);
      } else {
        await post({ action, source: newSource });
        setNotice("Worksheet settings saved.");
      }
    } catch (error) { setError(errorMessage(error)); }
    finally { if (action !== "preview") refresh(); setBusy(""); }
  }
  const names = [...new Set([...Object.keys(recruiters), ...(preview?.recruiters ?? [])])].sort();
  return <form className={section + " space-y-4"} onSubmit={e => { e.preventDefault(); void run("save_source"); }}>
    <h2 className="text-lg font-semibold">Google Sheet connection</h2>
    <p className="text-sm opacity-75">Share the anonymized worksheet with the configured Google service account as Viewer. Test the connection to identify columns and recruiters.</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <Field name="Spreadsheet URL or ID"><input className={field} required value={spreadsheet} onChange={e => { setSpreadsheet(e.target.value); setPreview(undefined); }}/></Field>
      <Field name="Worksheet name"><input className={field} required value={worksheet} onChange={e => { setWorksheet(e.target.value); setPreview(undefined); }}/></Field>
      <Field name="Header row"><input type="number" min={1} max={100} className={field} value={header} onChange={e => setHeader(Number(e.target.value))}/></Field>
      <Field name="Sync interval (minutes)"><input type="number" min={5} max={120} className={field} value={interval} onChange={e => setInterval(Number(e.target.value))}/></Field>
    </div>
    <details><summary className="cursor-pointer font-medium">Column mapping</summary>
      <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {columns.map(([key, name]) => <Field name={name} key={key}>
          <input className={field} maxLength={100} placeholder={preview?.mapping[key] ?? "Detect automatically"} value={mapping[key] ?? ""}
            onChange={e => setMapping(current => ({ ...current, [key]: e.target.value }))}/>
        </Field>)}
      </div>
    </details>
    {!!names.length && <details open><summary className="cursor-pointer font-medium">Map Sheet recruiters to ATS users</summary>
      <div className="mt-2 grid gap-3 sm:grid-cols-2">{names.map(name => <Field name={name} key={name}>
        <select className={field} value={recruiters[name] ?? 0} onChange={e => setRecruiters(value => ({ ...value, [name]: Number(e.target.value) }))}>
          <option value={0}>Unmapped</option>{users.map(user => <option value={user.id} key={user.id}>{user.full_name} · {user.email}</option>)}
        </select>
      </Field>)}</div>
    </details>}
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/> Enable scheduled Sheet sync</label>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={Boolean(busy) || !spreadsheet.trim() || !worksheet.trim()} onClick={() => void run("preview")}>Test connection and preview</button>
      <button className={button} disabled={Boolean(busy)}>Save worksheet settings</button>
      <button type="button" disabled={Boolean(busy) || !source} className={button} onClick={() => void run("sync")}>Sync saved worksheet now</button>
    </div>
    {busy && <p role="status" className="text-sm">Working…</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {error && <p role="alert" className="text-sm">{error}</p>}
    {preview && <div className="space-y-2 text-sm">
      <p>{preview.validRows} valid rows. {preview.issues.length} sample issues.</p>
      {preview.preview.map(row => <p key={row.sourceNo} className="border-t border-current/15 pt-2">#{row.sourceNo} · {row.date} · {row.recruiter} · {row.client} · {row.role} · {row.status}</p>)}
      {preview.issues.slice(0, 10).map((issue, index) => <p key={index}>Row {issue.row ?? "unknown"} · {issue.type}</p>)}
    </div>}
  </form>;
}

function GroupSettings({ audience, target, groups, refresh }: { audience: Audience; target?: Target; groups: Admin["groups"]; refresh: () => void }) {
  const [group, setGroup] = useState(String(target?.conversation_id ?? ""));
  const [enabled, setEnabled] = useState(target?.enabled ?? false);
  const [preview, setPreview] = useState("");
  const [slot, setSlot] = useState("eod");
  const [approved, setApproved] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function action(event?: FormEvent) {
    event?.preventDefault(); setMessage(""); setBusy(true);
    try {
      if (event) {
        await post({ action: "target", audience, conversationId: Number(group), enabled, approved });
        setMessage("Destination saved."); refresh();
      } else {
        setPreview((await post<{ message: string }>({ action: "preview_target", audience, slot })).message);
        setApproved(false);
      }
    } catch (error) { setMessage(errorMessage(error)); }
    finally { setBusy(false); }
  }
  return <form onSubmit={action} className={section + " space-y-3"}>
    <h3 className="font-semibold">{audience === "management" ? "Management group" : audience === "hourly" ? "Hourly updates group (dedicated)" : "Recruiting group"}</h3>
    <Field name="Destination"><select className={field} value={group} required onChange={e => { setGroup(e.target.value); setApproved(false); }}>
      <option value="">Choose a Chat group</option>{groups.map(group => <option key={group.id} value={group.id}>{group.name || "Unnamed Chat group"} · #{group.id}</option>)}
    </select></Field>
    <Field name="Report to preview"><select className={field} value={slot} onChange={e => { setSlot(e.target.value); setPreview(""); setApproved(false); }}>
      <option value="morning">Morning follow-ups</option><option value="pulse-1">Two-hour update</option>
      <option value="eod">End-of-day report</option><option value="weekly">Weekly report</option><option value="monthly">Monthly report</option>
    </select></Field>
    <button type="button" className={button} disabled={busy} onClick={() => void action()}>Preview report</button>
    {preview && <p className="whitespace-pre-wrap rounded-lg border border-current/15 p-3 text-sm">{preview}</p>}
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/>Enable reports and group mentions</label>
    {enabled && <label className="flex gap-2 text-sm"><input checked={approved} disabled={!preview} onChange={e => setApproved(e.target.checked)} type="checkbox"/>I approve this report and destination</label>}
    <button className={button} disabled={busy || !group || (enabled && !approved)}>Save destination</button>
    {message && <p role="status" className="text-sm">{message}</p>}
  </form>;
}

function ScheduleRow({ slot, refresh }: { slot: Slot; refresh: () => void }) {
  const [time, setTime] = useState(slot.local_time);
  const [enabled, setEnabled] = useState(slot.enabled);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const names: Record<string, string> = {
    morning: "Morning follow-ups", "pulse-1": "Update 1", "pulse-2": "Update 2", "pulse-3": "Update 3",
    "pulse-4": "Update 4", eod: "End of day", weekly: "Weekly · Monday", monthly: "Monthly · First working day",
  };
  return <form className="flex flex-wrap items-center gap-2 border-t border-current/15 py-2 text-sm" onSubmit={async e => {
    e.preventDefault(); setBusy(true); setMessage("");
    try { await post({ action: "schedule", slot: slot.slot_key, localTime: time, enabled }); setMessage("Saved"); refresh(); }
    catch (error) { setMessage(errorMessage(error)); }
    finally { setBusy(false); }
  }}>
    <span className="flex-1">{names[slot.slot_key]}</span>
    <input aria-label={`${names[slot.slot_key]} time IST`} type="time" required value={time} onChange={e => setTime(e.target.value)} className="rounded-lg border border-current/25 bg-transparent p-2"/>
    <label className="flex gap-1"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/> Active</label>
    <button className={button} disabled={busy}>Save</button>{message && <span role="status">{message}</span>}
  </form>;
}

function RuntimeHealthStrip({ runtime, serviceAccountEmail }: { runtime?: RuntimeHealth; serviceAccountEmail?: string | null }) {
  if (!runtime) return null;
  const items: Array<[string, boolean, string]> = [
    ["Bot flag", runtime.botEnabled, runtime.botEnabled ? "ON" : "OFF"],
    ["Chat delivery", runtime.deliveryEnabled, runtime.deliveryEnabled ? "ON" : "OFF"],
    ["AI tool agent", runtime.chatAiEnabled && runtime.hasOpenAiKey, runtime.chatAiEnabled ? (runtime.hasOpenAiKey ? runtime.model : "No OPENAI_API_KEY") : "OFF"],
    ["Redis queue", runtime.hasRedis, runtime.hasRedis ? "Connected" : runtime.inlineFallback ? "Inline fallback active" : "Missing"],
    ["Google Sheet", runtime.googleConfigured, runtime.googleConfigured ? (runtime.googleWriteEnabled ? "Read + Write" : "Read-only") : "Not configured"],
  ];
  return <section className={section + " space-y-2"}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold">Bot runtime health</h2>
      <span className="text-xs opacity-75">
        Queued: {runtime.queuedMentions} · Stuck &gt;90s: {runtime.stuckMentions} · Failed 24h: {runtime.failedMentions24h}
      </span>
    </div>
    <div className="flex flex-wrap gap-2 text-xs">
      {items.map(([label, ok, detail]) => (
        <span key={label} className={`rounded-full border px-2.5 py-1 ${ok ? "border-emerald-500/40 bg-emerald-500/10" : "border-amber-500/40 bg-amber-500/10"}`}>
          {label}: <strong>{detail}</strong>
        </span>
      ))}
    </div>
    {serviceAccountEmail && <p className="text-xs opacity-75">Service account email: <code className="select-all">{serviceAccountEmail}</code></p>}
  </section>;
}

function DailyActivityPanel({ source }: { source: Source | null }) {
  const todayIst = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const [from, setFrom] = useState(todayIst);
  const [to, setTo] = useState(todayIst);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMsg, setPushMsg] = useState("");
  const { data, error } = useSWR<DailyActivityPayload>(
    `${endpoint}/daily-activity?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    load
  );
  async function pushToSheet() {
    setPushBusy(true); setPushMsg("");
    try {
      const res = await fetch(`${endpoint}/daily-activity`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "push_sheet", from, to }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Push failed");
      setPushMsg(`Pushed ${json.pushed} recruiter rows to tab "${json.tabName}".`);
    } catch (e) { setPushMsg(errorMessage(e)); }
    finally { setPushBusy(false); }
  }
  return <section className={section + " space-y-3"}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">Recruiter daily activities Sheet</h2>
        <p className="text-sm opacity-75">Download the exact Sheet template for recruiters, inspect auto-computed ATS daily activity, or push a Daily Activity Summary tab to Google Sheets.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <a className={button} href={`${endpoint}/daily-activity?template=csv`}>Download Sheet template CSV</a>
        <a className={button} href={`${endpoint}/daily-activity?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&format=csv`}>Export activity CSV</a>
        <button type="button" className={button} disabled={pushBusy || !source || !data?.googleWriteEnabled} onClick={() => void pushToSheet()}>
          {pushBusy ? "Pushing…" : "Sync to Google Sheet tab"}
        </button>
      </div>
    </div>
    {!data?.googleWriteEnabled && <p className="text-xs opacity-75">To enable automatic ATS → Google Sheet push, grant Editor access to the service account on your spreadsheet and set <code>RECRUITMENT_GOOGLE_WRITE_ENABLED=true</code>.</p>}
    {pushMsg && <p role="status" className="text-sm">{pushMsg}</p>}
    <div className="flex flex-wrap gap-3 text-sm">
      <Field name="From (IST)"><DatePicker value={from} onChange={setFrom} max={to || undefined} /></Field>
      <Field name="To (IST)"><DatePicker value={to} onChange={setTo} min={from || undefined} /></Field>
    </div>
    {error && <p role="alert" className="text-sm">{errorMessage(error)}</p>}
    {data && <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-current/20 opacity-75">
          <tr>
            <th className="py-2 pr-3">Recruiter</th><th className="px-2">Candidates</th><th className="px-2">Submissions</th>
            <th className="px-2">Stage moves</th><th className="px-2">Screening</th><th className="px-2">Int. sched.</th>
            <th className="px-2">Int. done</th><th className="px-2">Selected</th><th className="pl-2">Emails</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.length ? data.rows.map(r => (
            <tr key={r.user_id} className="border-b border-current/10 tabular-nums">
              <td className="py-1.5 pr-3 font-medium">{r.recruiter}</td>
              <td className="px-2">{r.candidates_added}</td><td className="px-2">{r.submissions}</td>
              <td className="px-2">{r.stage_moves}</td><td className="px-2">{r.screening_sent}</td>
              <td className="px-2">{r.interviews_scheduled}</td><td className="px-2">{r.interviews_completed}</td>
              <td className="px-2">{r.selected}</td><td className="pl-2">{r.emails_sent}</td>
            </tr>
          )) : <tr><td colSpan={9} className="py-3 opacity-75">No recruiter activity recorded for this IST date range.</td></tr>}
        </tbody>
      </table>
    </div>}
    {data?.feedbackDropdowns?.length ? <details className="text-xs opacity-80">
      <summary className="cursor-pointer font-medium">Recommended Google Sheet dropdown values (Client Feedback column)</summary>
      <p className="mt-1 select-all">{data.feedbackDropdowns.join(", ")}</p>
    </details> : null}
  </section>;
}

const hourLabel = (h: number) => `${h === 0 ? 12 : h > 12 ? h - 12 : h}:00 ${h >= 12 ? "PM" : "AM"}`;

function HourlyGroupCreator({ users, existingTarget, refresh }: { users: Admin["recruiters"]; existingTarget?: Target; refresh: () => void }) {
  const [name, setName] = useState("Aasthix AI Hourly Updates");
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  function toggle(id: number) {
    setSelected(curr => (curr.includes(id) ? curr.filter(x => x !== id) : [...curr, id]));
  }

  async function create() {
    setBusy(true); setMsg("");
    try {
      const res = await post<{ conversationId: number; name: string }>({ action: "create_hourly_group", name, memberIds: selected });
      setMsg(`Created "${res.name}" (#${res.conversationId}) and linked it for 9 AM – 9 PM hourly updates.`);
      refresh();
    } catch (e) {
      setMsg(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return <section className={section + " space-y-3"}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="font-semibold">Create dedicated hourly updates group</h3>
        <p className="text-xs opacity-75">
          {existingTarget?.enabled
            ? `Currently linked to Chat group #${existingTarget.conversation_id}. Creating a new group replaces it as the hourly destination.`
            : "Creates a brand-new Chat group and routes 9 AM – 9 PM Mon–Fri hourly Sheet updates ONLY there (keeping Management & Recruiting quiet)."}
        </p>
      </div>
    </div>
    <Field name="Group name">
      <input className={field} value={name} maxLength={100} onChange={e => setName(e.target.value)} />
    </Field>
    <div className="max-h-36 overflow-y-auto rounded-lg border border-current/15 p-2 text-xs space-y-1">
      <p className="font-medium opacity-75">Select members to add (you are added automatically):</p>
      {users.filter(u => u.email !== "recruitment-bot@aasthix.invalid").map(u => {
        const uid = Number(u.id);
        return <label key={uid} className="flex items-center gap-2">
          <input type="checkbox" checked={selected.includes(uid)} onChange={() => toggle(uid)} />
          <span>{u.full_name} · {u.email}</span>
        </label>;
      })}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} disabled={busy || name.trim().length < 2} onClick={() => void create()}>
        {busy ? "Creating…" : "Create hourly updates group"}
      </button>
      {msg && <span role="status" className="text-xs">{msg}</span>}
    </div>
  </section>;
}

function HourlyScheduleCard({ config, nextRun, refresh }: { config?: HourlyScheduleConfig; nextRun?: string; refresh: () => void }) {
  const [enabled, setEnabled] = useState(config?.enabled ?? true);
  const [startHour, setStartHour] = useState(config?.start_hour ?? 9);
  const [endHour, setEndHour] = useState(config?.end_hour ?? 21);
  const [weekdaysOnly, setWeekdaysOnly] = useState(config?.weekdays_only ?? true);
  const [skipIfNoChange, setSkipIfNoChange] = useState(config?.skip_if_no_change ?? true);
  const [sendToRecruiting, setSendToRecruiting] = useState(config?.send_to_recruiting ?? true);
  const [includeAtsDelta, setIncludeAtsDelta] = useState(config?.include_ats_delta ?? false);
  const [holidays, setHolidays] = useState((config?.excluded_dates ?? []).join(", "));
  const [preview, setPreview] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg("");
    const excludedDates = holidays.split(",").map(s => s.trim()).filter(Boolean);
    try {
      await post({
        action: "hourly_schedule",
        schedule: { enabled, startHour, endHour, weekdaysOnly, skipIfNoChange, sendToRecruiting, includeAtsDelta, excludedDates },
      });
      setMsg("Hourly schedule saved.");
      refresh();
    } catch (err) {
      setMsg(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function loadPreview() {
    setBusy(true); setMsg("");
    try {
      const res = await post<{ message: string }>({ action: "preview_hourly", audience: "management", includeAtsDelta });
      setPreview(res.message);
    } catch (err) {
      setMsg(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const hours = Array.from({ length: 24 }, (_, i) => i);
  return <form onSubmit={save} className={section + " space-y-3"}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="font-semibold">Hourly Sheet updates (Mon–Fri, IST)</h3>
        <p className="text-xs opacity-75">Supersedes legacy 2-hour pulses and aligns EOD to the end hour (zero duplicate posts).</p>
      </div>
      {nextRun && <span className="rounded-full border border-current/20 px-2.5 py-1 text-xs">Next run: <strong>{nextRun}</strong></span>}
    </div>
    <div className="grid gap-3 sm:grid-cols-3">
      <Field name="Start hour (IST)">
        <select className={field} value={startHour} onChange={e => setStartHour(Number(e.target.value))}>
          {hours.map(h => <option key={h} value={h}>{hourLabel(h)} ({String(h).padStart(2, "0")}:00)</option>)}
        </select>
      </Field>
      <Field name="End hour (IST)">
        <select className={field} value={endHour} onChange={e => setEndHour(Number(e.target.value))}>
          {hours.map(h => <option key={h} value={h}>{hourLabel(h)} ({String(h).padStart(2, "0")}:00)</option>)}
        </select>
      </Field>
      <Field name="Excluded holiday dates (YYYY-MM-DD)">
        <input className={field} placeholder="2026-12-25, 2027-01-26" value={holidays} onChange={e => setHolidays(e.target.value)}/>
      </Field>
    </div>
    <div className="grid gap-2 text-sm sm:grid-cols-2">
      <label className="flex items-center gap-2"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/> Enable hourly Sheet updates</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={weekdaysOnly} onChange={e => setWeekdaysOnly(e.target.checked)}/> Weekdays only (skip Sat &amp; Sun)</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={skipIfNoChange} onChange={e => setSkipIfNoChange(e.target.checked)}/> Skip quiet hours (0 new / 0 changes)</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={sendToRecruiting} onChange={e => setSendToRecruiting(e.target.checked)}/> Send hourly ticks to Recruiting group</label>
      <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" checked={includeAtsDelta} onChange={e => setIncludeAtsDelta(e.target.checked)}/> Include 1-line ATS delta (interviews scheduled &amp; stage moves today)</label>
    </div>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={busy} onClick={() => void loadPreview()}>Preview hourly message</button>
      <button className={button} disabled={busy || endHour < startHour}>Save hourly schedule</button>
      {msg && <span role="status" className="self-center text-sm">{msg}</span>}
    </div>
    {preview && <p className="whitespace-pre-wrap rounded-lg border border-current/15 p-3 text-xs">{preview}</p>}
  </form>;
}

export default function RecruitmentAdmin() {
  const { data, mutate, error } = useSWR<Admin>(`${endpoint}?view=admin`, load, { shouldRetryOnError: false });
  const [notice, setNotice] = useState("");
  const refresh = () => { void mutate(); };
  async function flag(body: object) {
    try { await post(body); setNotice("Review updated."); refresh(); }
    catch (error) { setNotice(errorMessage(error)); }
  }
  if (error) return <p role="alert">{errorMessage(error)}</p>;
  if (!data) return <p role="status">Loading bot settings…</p>;
  return <div className="space-y-4">
    <RuntimeHealthStrip runtime={data.runtime} serviceAccountEmail={data.serviceAccountEmail}/>
    <DailyActivityPanel source={data.source}/>
    <SourceSettings source={data.source} users={data.recruiters} refresh={refresh}/>
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Chat report destinations</h2>
      <p className="text-sm opacity-75">Server delivery is {data.deliverySwitch ? "enabled" : "off"}. Scheduled times are in IST.</p>
      <div className="grid gap-3 lg:grid-cols-3">
        {(["management", "recruiting", "hourly"] as const).map(audience => <GroupSettings key={audience} audience={audience}
          target={data.targets.find(target => target.audience === audience)} groups={data.groups} refresh={refresh}/>)}
      </div>
      <HourlyGroupCreator users={data.recruiters} existingTarget={data.targets.find(target => target.audience === "hourly")} refresh={refresh}/>
      <HourlyScheduleCard config={data.hourlySchedule} nextRun={data.nextHourlyRun} refresh={refresh}/>
      <details className={section}><summary className="cursor-pointer font-semibold">Legacy / weekly / monthly schedule</summary>
        <div className="mt-2">{data.schedule.map(slot => <ScheduleRow key={slot.slot_key} slot={slot} refresh={refresh}/>)}</div>
      </details>
    </section>
    <section className={section + " space-y-3"}>
      <h2 className="text-lg font-semibold">Sync issues and feedback review</h2>
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {data.source && <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={e => {
        e.preventDefault(); void flag({ action: "threshold", hours: Number(new FormData(e.currentTarget).get("hours")) });
      }}><Field name="Client feedback overdue after (hours)"><input type="number" name="hours" min={1} max={720} required className={field}
        defaultValue={data.source.overdue_hours ?? 48}/></Field><button className={button}>Save threshold</button></form>}
      {!data.issues.length && <p className="text-sm opacity-75">No open Sheet issues.</p>}
      {data.issues.map(issue => <div key={issue.issue_key} className="flex flex-wrap items-center justify-between gap-2 border-t border-current/15 pt-2 text-sm">
        <span>{issue.issue_type}{issue.source_no ? ` · #${issue.source_no}` : ""}{issue.row_hint ? ` · row ${issue.row_hint}` : ""}</span>
        {issue.acknowledged_at ? <span>Acknowledged</span> : <button type="button" className={button} onClick={() => void flag({ action: "acknowledge", issue: issue.issue_key })}>Acknowledge</button>}
      </div>)}
      {data.reviews.map(row => <form key={row.id} className="space-y-2 border-t border-current/15 pt-2 text-sm" onSubmit={e => {
        e.preventDefault(); const status = new FormData(e.currentTarget).get("status");
        void flag({ action: "review", id: Number(row.id), status });
      }}>
        <p>#{row.source_no} · {row.candidate} · {row.client}</p><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{row.feedback}</p>
        {row.suggested_status && <p className="opacity-75">AI suggestion · {row.suggested_status}</p>}
        <div className="flex flex-wrap gap-2"><select name="status" aria-label={`Status for submission ${row.source_no}`} defaultValue="" required className={field + " sm:w-auto"}>
          <option value="">Select reviewed status</option>{reviewStatuses.map(status => <option key={status}>{status}</option>)}
        </select><button className={button}>Save reviewed status</button></div>
      </form>)}
    </section>
    <details className={section}><summary className="cursor-pointer font-semibold">Link a Sheet submission to ATS</summary>
      <p className="my-2 text-sm opacity-75">Find the two record IDs in Candidate lookup. The candidate identifier, client and role must agree.</p>
      <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={e => {
        e.preventDefault(); const input = new FormData(e.currentTarget);
        const applicationId = String(input.get("applicationId") ?? "");
        void flag({ action: "link", submissionId: Number(input.get("submissionId")), applicationId: applicationId ? Number(applicationId) : null });
      }}>
        <Field name="Sheet record ID"><input className={field} name="submissionId" type="number" min={1} required/></Field>
        <Field name="ATS application ID"><input className={field} name="applicationId" type="number" min={1}/></Field>
        <button className={button}>Save link</button>
      </form>
      <p className="mt-2 text-sm opacity-75">Clear the ATS application ID to remove an existing link.</p>
      {notice && <p role="status" className="mt-2 text-sm">{notice}</p>}
    </details>
    <details className={section}><summary className="cursor-pointer font-semibold">Recent sync history</summary>
      {data.sync.map(run => <p className="mt-2 text-sm" key={run.id}>{localDate(run.started_at)} · {run.ok === null ? "In progress" : run.ok ? "Completed" : "Failed"} · {run.error || Object.entries(run.counts).map(([key, value]) => `${key} ${value}`).join(" · ")}</p>)}
    </details>
    <details className={section}><summary className="cursor-pointer font-semibold">Recent deliveries and audit</summary>
      {data.deliveries.map(run => <p className="mt-2 text-sm" key={run.delivery_key}>{localDate(run.delivered_at)} · {run.audience} · {run.delivery_key}</p>)}
      {data.trail.map(event => <p className="mt-2 text-sm" key={event.id}>{localDate(event.created_at)} · {event.action} · User {event.actor_id ?? "system"}</p>)}
    </details>
  </div>;
}
