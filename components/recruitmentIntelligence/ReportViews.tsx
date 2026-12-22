"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Bot, ChevronLeft, Send } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { describeInterview } from "@/lib/recruitmentIntelligence/question";
import type { Kind, Period, Report } from "@/lib/recruitmentIntelligence/report";

export const endpoint = "/api/recruitment-intelligence";
export const post = <T,>(body: object) => apiFetchJson<T>(endpoint, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
export const load = <T,>(url: string) => apiFetchJson<T>(url);
export const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Try again in a moment.";
const label = (value: string) => value.toLowerCase().replace(/_/g, " ").replace(/^\w/, first => first.toUpperCase());
const unavailable = "Data unavailable";
type Counts = { label: string; count: number }[];

function CountsTable({ title, items }: { title: string; items: Counts }) {
  return <section className="min-w-0 rounded-xl border border-current/15 p-3">
    <h3 className="mb-2 font-semibold">{title}</h3>
    {items.length ? <table className="w-full text-sm"><tbody>
      {items.map(item => <tr className="border-t border-current/10" key={item.label}>
        <th scope="row" className="p-2 text-left font-normal [overflow-wrap:anywhere]">{item.label}</th>
        <td className="p-2 text-right tabular-nums">{item.count}</td>
      </tr>)}
    </tbody></table> : <p className="text-sm opacity-75">No records in scope.</p>}
  </section>;
}

export function ReportView({ result, kind = "overview", period, compact = false, filters = "" }: {
  result: Report; kind?: Kind; period: Period; compact?: boolean; filters?: string;
}) {
  const totals = result.totals;
  const stats = totals ? [
    ["Submissions", totals.submissions], ["Unique candidates", totals.candidates ?? unavailable],
    ["Pending feedback now", totals.pending], [`Overdue ${result.overdueHours} hours`, totals.overdue],
    ["Available within 15 days", totals.available ?? unavailable], ["Data issues", result.issueCount],
  ] : [];
  const showFollowups = kind === "overview" || kind === "pending" || kind === "joining";
  const changeList = result.changes.filter(item => kind === "joining" ? /JOIN|OFFER|SELECT/.test(item.label) :
    kind === "rejections" ? /REJECT|DECLIN/.test(item.label) : kind === "interviews" ? /INTERVIEW|L1|L2|HR_ROUND/.test(item.label) : true);
  const prettyTime = result.lastSuccessAt ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })
    .format(new Date(result.lastSuccessAt)) : unavailable;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="font-semibold">{result.bounds.from} to {result.bounds.to} · IST</p>
        <p className="text-sm opacity-75">Google Sheet last synced {prettyTime}{result.lastSuccessAt ? " IST" : ""}</p>
      </div>
      {totals && <div className="flex gap-3 text-sm"><a className="underline" href={`${endpoint}?period=${period}&format=csv${filters}`}>CSV</a>
        <a className="underline" href={`${endpoint}?period=${period}&format=pdf${filters}`}>PDF</a></div>}
    </div>
    {result.stale && <p className="rounded-lg border border-amber-500/50 p-3 text-sm" role="status">
      {totals ? "Sheet data is stale. This report uses the last successful sync." : "Connect and sync a worksheet to see recruitment data."}
    </p>}
    {!!result.atsWork.length && (kind === "overview" || kind === "interviews" || kind === "pending") && <details className="rounded-xl border border-current/15 p-3">
      <summary className="cursor-pointer font-semibold">ATS assignments and recorded interviews</summary>
      <p className="mb-2 text-sm opacity-75">Up to 100 authorized ATS records, separate from Sheet submission totals.</p>
      <ul className="space-y-2 text-sm">{result.atsWork.slice(0, compact ? 10 : 100).map(item => <li key={item.id}>
        {item.recruiter || "Unassigned"} · {item.client} · {item.role} · {item.stage}
        {item.interview_datetime && ` · Interview ${new Date(item.interview_datetime).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST`}
      </li>)}</ul>
    </details>}
    {totals && <>
      <dl className="grid grid-cols-2 gap-2 lg:grid-cols-3">
        {stats.map(([name, value]) => <div key={name} className="rounded-xl border border-current/15 px-3 py-2">
          <dt className="text-sm opacity-75">{name}</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
        </div>)}
      </dl>
      {totals.identityMissing > 0 && <p className="text-sm opacity-75">{totals.identityMissing} submissions lack a reliable candidate identifier. Identified candidates: {totals.identifiedCandidates}.</p>}
      {result.previousWeek !== null && <p className="text-sm opacity-75">Submissions in the preceding full week: {result.previousWeek}.</p>}
      <div className="grid gap-3 md:grid-cols-2">
        {(kind === "overview" || kind === "recruiter") && <CountsTable title="Submissions by recruiter" items={result.recruiters}/>}
        {(kind === "overview" || kind === "client") && <CountsTable title="Submissions by client" items={result.clients}/>}
        {kind === "overview" && !compact && <CountsTable title="Submissions by role" items={result.roles}/>}
        {(kind === "overview" || kind === "pending") && <CountsTable title="Current pipeline" items={result.pipeline.map(item => ({ ...item, label: label(item.label) }))}/>}
        {kind !== "client" && kind !== "recruiter" && <CountsTable title="Status changes detected in this period"
          items={changeList.map(item => ({ ...item, label: label(item.label) }))}/>}
      </div>
      {showFollowups && <section>
        <h3 className="font-semibold">Current follow-ups</h3>
        <p className="mb-2 text-sm opacity-75">Oldest submissions first. Dates in Sheet feedback require confirmation.</p>
        <ul className="space-y-2">
          {result.followups.filter(item => kind !== "joining" || /OFFER|JOIN|SELECT/.test(item.status)).slice(0, compact ? 8 : 100).map(item =>
            <li key={item.source_no} className="rounded-lg border border-current/15 p-2 text-sm [overflow-wrap:anywhere]">
              <a className="underline" href={`/recruitment-intelligence?submission=${encodeURIComponent(item.source_no)}#candidate-lookup`}>#{item.source_no}</a>
              {" · "}{item.client} · {item.role} · {item.recruiter} · {item.next_action || label(item.status)} · {item.age_days} days{item.due_date && ` · Follow-up date ${item.due_date}`}
            </li>)}
        </ul>
        {!result.followups.length && <p className="text-sm opacity-75">No open follow-ups in scope.</p>}
      </section>}
    </>}
  </div>;
}

type CandidateResult = {
  stale: boolean;
  sheet: { id: string; source_no: string; candidate: string; client: string; role: string; submitted_on: string; feedback: string; status: string; notice_days: number | null; missing_since?: string;
    last_status: { detected_at: string; previous_status: string; current_status: string; previous_feedback: string; current_feedback: string }[] | null }[];
  ats: { id: string; full_name: string; skills?: string; location?: string; can_open_profile: boolean; applications: { id: string; client: string; role: string; stage: string; interview_datetime?: string; interview_round_status?: string; match?: number; interview_history: { created_at: string; event_type: string; new_round_label: string | null }[] }[] }[];
};
export function CandidateLookup({ initialTerm = "" }: { initialTerm?: string }) {
  const [term, setTerm] = useState(initialTerm);
  const [result, setResult] = useState<CandidateResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function search(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(""); setResult(undefined);
    try { setResult(await post<CandidateResult>({ action: "candidate", term })); }
    catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  }
  return <details id="candidate-lookup" open={Boolean(initialTerm) || undefined} className="rounded-xl border border-current/15 p-3">
    <summary className="cursor-pointer font-semibold">Candidate lookup</summary>
    <form className="mt-3 flex flex-wrap gap-2" onSubmit={search}>
      <label className="min-w-0 flex-1"><span className="sr-only">Candidate name, email, phone, Sheet S.No or ATS ID</span>
        <input className="w-full rounded-lg border border-current/25 bg-transparent p-2" value={term} onChange={e => setTerm(e.target.value)}
          placeholder="Name, email, phone, Sheet #, or ATS ID" minLength={2} maxLength={150} required/>
      </label>
      <button className="rounded-lg border border-current/25 px-3 text-sm" disabled={busy}>{busy ? "Searching…" : "Search"}</button>
    </form>
    {error && <p className="mt-2 text-sm" role="alert">{error}</p>}
    {result && <CandidateResults result={result}/>}
  </details>;
}

function CandidateResults({ result, expanded = false }: { result: CandidateResult; expanded?: boolean }) {
  return <div className="mt-3 grid gap-3 lg:grid-cols-2">
      <section><h4 className="font-semibold">Google Sheet</h4>
        {result.stale && <p className="text-sm opacity-75">The Sheet snapshot is stale or unavailable.</p>}
        {!result.sheet.length && <p className="text-sm opacity-75">No authorized Sheet matches.</p>}
        {result.sheet.map(row => <details open={expanded && result.sheet.length === 1 || undefined} className="mt-2 rounded-lg border border-current/15 p-2 text-sm" key={row.id}>
          <summary className="cursor-pointer">{row.candidate} · {row.client} · #{row.source_no}</summary>
          <p className="mt-1">{row.role} · {row.submitted_on} · {label(row.status)} · Sheet record ID {row.id}</p>
          {row.missing_since && <p className="opacity-75">Historical record. The submission has disappeared from the worksheet.</p>}
          {row.feedback && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{row.feedback}</p>}
          {row.last_status?.map((change, index) => <div key={index} className="mt-2 border-t border-current/15 pt-1">
            <p>{new Date(change.detected_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST · {label(change.previous_status)} → {label(change.current_status)}</p>
            {change.previous_feedback !== change.current_feedback && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{change.previous_feedback || "No feedback"} → {change.current_feedback || "No feedback"}</p>}
          </div>)}
        </details>)}
      </section>
      <section><h4 className="font-semibold">ATS candidate records</h4>
        {!result.ats.length && <p className="text-sm opacity-75">No authorized ATS matches.</p>}
        {result.ats.map(row => <details open={expanded && result.ats.length === 1 || undefined} key={row.id} className="mt-2 rounded-lg border border-current/15 p-2 text-sm">
          <summary className="cursor-pointer">{row.full_name} · ATS #{row.id}</summary>
                    <p className="mt-2">{[row.location, row.skills].filter(Boolean).join(" · ")}</p>
          {row.can_open_profile && <Link className="underline" href={`/candidates/${row.id}`}>Open candidate profile</Link>}
          <ul className="mt-2 space-y-2">{row.applications.map(item => <li key={item.id}>
            {item.client} · {item.role} · {item.stage} · Application #{item.id}{item.match != null && ` · JD match ${item.match}%`}
            {item.interview_datetime && <p>{describeInterview(item.interview_datetime, item.interview_round_status)}</p>}
            {item.interview_history.map((event, index) => <p key={index}>{new Date(event.created_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })} · {event.event_type} {event.new_round_label}</p>)}
          </li>)}</ul>
        </details>)}
      </section>
    </div>;
}

const suggestions = [
  "Who has interviews today?",
  "How many open jobs?",
  "Pipeline breakdown",
  "Show recruiter workload",
  "Which clients have open roles?",
  "Stale applications over 7 days",
  "Pending screening tests",
  "Offers and joining status",
];
const thinkingPhases = [
  "Understanding your question…",
  "Checking ATS boards & records…",
  "Cross-referencing pipeline & owners…",
  "Drafting grounded answer…",
];
type SourceChip = { label: string; href: string };
type Turn = { kind: Kind; period: Period; report: Report; filters?: Record<string, string> }
  | { candidate: CandidateResult }
  | { answer: string; source?: string; sources?: SourceChip[] };
type ChatEntry = { id: string; question: string; turn?: Turn; assistantReply?: string | null; sources?: SourceChip[]; error?: string };

export function BotConversation({ onBack }: { onBack: () => void }) {
  const { data, mutate } = useSWR<{ history: { id: string; question: string; assistant_reply?: string | null; sources?: SourceChip[] }[] }>(`${endpoint}?view=history`, load);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [phaseIdx, setPhaseIdx] = useState(0);
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [legacyQuestions, setLegacyQuestions] = useState<string[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!data?.history?.length || entries.length > 0 || legacyQuestions.length > 0) return;
    const withReplies = data.history.filter((h) => Boolean(h.assistant_reply));
    const olderOnly = data.history.filter((h) => !h.assistant_reply).map((h) => h.question);
    setLegacyQuestions(olderOnly);
    setEntries(
      withReplies.map((h) => ({
        id: `h-${h.id}`,
        question: h.question,
        assistantReply: h.assistant_reply ?? null,
        sources: Array.isArray(h.sources) ? h.sources : [],
      }))
    );
  }, [data, entries.length, legacyQuestions.length]);

  useEffect(() => {
    if (!busy) {
      setPhaseIdx(0);
      return;
    }
    const timer = window.setInterval(() => setPhaseIdx((i) => Math.min(thinkingPhases.length - 1, i + 1)), 1_600);
    return () => window.clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [entries, busy]);

  async function ask(text: string) {
    const trimmed = text.trim();
    if (busy || trimmed.length < 2) return;
    const tempId = `t-${Date.now()}`;
    setBusy(true);
    setQuestion("");
    setEntries((prev) => [...prev, { id: tempId, question: trimmed }]);
    try {
      const response = await post<Turn>({ action: "question", question: trimmed });
      setEntries((prev) => prev.map((e) => (e.id === tempId ? { ...e, turn: response } : e)));
      void mutate();
    } catch (error) {
      setEntries((prev) => prev.map((e) => (e.id === tempId ? { ...e, error: errorMessage(error) } : e)));
    } finally {
      setBusy(false);
    }
  }

  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--chat-surface)] text-[var(--chat-text)]">
    <header className="flex flex-wrap items-center gap-3 border-b border-[var(--chat-border)] px-4 py-3">
      <button type="button" aria-label="Back to conversations" onClick={onBack} className="p-2"><ChevronLeft className="h-5 w-5"/></button>
      <Bot aria-hidden className="h-6 w-6 text-[var(--chat-primary)]"/>
      <div className="flex-1"><h2 data-chat-visible className="font-semibold">Aasthix AI</h2><p className="text-sm text-[var(--chat-muted)]">All ATS boards · multi-turn assistant</p></div>
      <Link href="/recruitment-intelligence" className="text-sm underline">Dashboard</Link>
    </header>
    <div ref={scrollRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
      <div className="flex flex-wrap gap-2">{suggestions.map(text => <button key={text} type="button" disabled={busy}
        onClick={() => void ask(text)} className="rounded-full border border-[var(--chat-border)] px-3 py-1.5 text-xs hover:border-[var(--chat-primary)]">{text}</button>)}</div>
      <CandidateLookup/>
      {legacyQuestions.length > 0 && (
        <details className="rounded-xl border border-[var(--chat-border)] px-3 py-2 text-xs text-[var(--chat-muted)]">
          <summary className="cursor-pointer font-medium">Older questions ({legacyQuestions.length}) — click any to re-ask</summary>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[...new Set(legacyQuestions)].map((q) => (
              <button key={q} type="button" disabled={busy} onClick={() => void ask(q)} className="rounded-full border border-[var(--chat-border)] px-2.5 py-1 hover:border-[var(--chat-primary)]">
                {q}
              </button>
            ))}
          </div>
        </details>
      )}
      <div className="space-y-4">
        {entries.map((entry) => {
          const sources: SourceChip[] = entry.turn && "answer" in entry.turn
            ? (entry.turn.sources?.length ? entry.turn.sources : entry.turn.source ? [{ label: "Open source board", href: entry.turn.source }] : [])
            : (entry.sources ?? []);
          return <div key={entry.id} className="space-y-2">
            <div className="flex justify-end">
              <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[var(--chat-primary)] px-3.5 py-2 text-sm text-white [overflow-wrap:anywhere]">{entry.question}</div>
            </div>
            {entry.error ? (
              <div role="alert" className="max-w-[90%] rounded-2xl rounded-tl-sm border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-sm">
                {entry.error} <button type="button" disabled={busy} className="ml-2 underline" onClick={() => void ask(entry.question)}>Retry</button>
              </div>
            ) : entry.turn ? (
              <div className="max-w-[95%] rounded-2xl rounded-tl-sm border border-[var(--chat-border)] px-3.5 py-2.5 text-sm">
                {"candidate" in entry.turn
                  ? <CandidateResults result={entry.turn.candidate} expanded/>
                  : "answer" in entry.turn
                    ? <>
                        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{entry.turn.answer}</p>
                        {sources.length > 0 && <div className="mt-2 flex flex-wrap gap-2">
                          {sources.map(s => <Link key={s.href} className="rounded-full border border-[var(--chat-border)] px-2.5 py-0.5 text-xs text-[var(--chat-primary)] hover:underline" href={s.href}>{s.label}</Link>)}
                        </div>}
                      </>
                    : <ReportView result={entry.turn.report} kind={entry.turn.kind} period={entry.turn.period}
                        filters={entry.turn.filters && Object.keys(entry.turn.filters).length ? "&" + new URLSearchParams(entry.turn.filters) : ""} compact/>}
              </div>
            ) : entry.assistantReply ? (
              <div className="max-w-[95%] rounded-2xl rounded-tl-sm border border-[var(--chat-border)] px-3.5 py-2.5 text-sm">
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{entry.assistantReply}</p>
                {sources.length > 0 && <div className="mt-2 flex flex-wrap gap-2">
                  {sources.map(s => <Link key={s.href} className="rounded-full border border-[var(--chat-border)] px-2.5 py-0.5 text-xs text-[var(--chat-primary)] hover:underline" href={s.href}>{s.label}</Link>)}
                </div>}
              </div>
            ) : null}
          </div>;
        })}
        {busy && (
          <div role="status" aria-live="polite" className="flex max-w-[85%] items-center gap-2.5 rounded-2xl rounded-tl-sm border border-[var(--chat-border)] px-3.5 py-2.5 text-sm">
            <span className="inline-flex items-center gap-1" aria-hidden>
              <span className="h-2 w-2 animate-bounce rounded-full bg-[var(--chat-primary)] [animation-delay:-0.3s]" />
              <span className="h-2 w-2 animate-bounce rounded-full bg-[var(--chat-primary)] [animation-delay:-0.15s]" />
              <span className="h-2 w-2 animate-bounce rounded-full bg-[var(--chat-primary)]" />
            </span>
            <span className="text-[var(--chat-muted)]">{thinkingPhases[phaseIdx]}</span>
          </div>
        )}
      </div>
    </div>
    <form className="flex gap-2 border-t border-[var(--chat-border)] p-3" onSubmit={e => { e.preventDefault(); void ask(question); }}>
      <input aria-label="Ask Aasthix AI" value={question} onChange={e => setQuestion(e.target.value)} maxLength={600} placeholder="Ask about candidates, jobs, clients, pipeline, interviews, offers, or follow up…"
        className="min-w-0 flex-1 rounded-xl border border-[var(--chat-border)] bg-transparent p-2 text-sm"/>
      <button aria-label="Send question" disabled={busy || question.trim().length < 2} className="rounded-xl bg-[var(--chat-primary)] px-3 text-white disabled:opacity-50"><Send className="h-4 w-4"/></button>
    </form>
  </section>;
}
